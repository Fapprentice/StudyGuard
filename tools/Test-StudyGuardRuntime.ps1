param(
    [Parameter(Mandatory)][string]$BuildDirectory,
    [ValidateRange(1,65535)][int]$Port = 39100
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-GuardListener {
    $owners = @(Get-NetTCPConnection -State Listen -LocalPort $Port |
        Select-Object -ExpandProperty OwningProcess -Unique)
    if ($owners.Count -ne 1) { throw "Expected one listener on port $Port" }
    $listener = Get-Process -Id $owners[0]
    if ($listener.ProcessName -ne 'StudyGuard') { throw "Unexpected listener on port $Port" }
    return $listener
}

$expected = (Resolve-Path -LiteralPath (Join-Path $BuildDirectory 'win-unpacked/resources')).Path
$listener = Get-GuardListener
$actual = Join-Path (Split-Path -Parent $listener.Path) 'resources'
$guard = Join-Path $expected 'app-guard'
$files = @(Get-ChildItem -LiteralPath $guard -File -Recurse)
if (!(Test-Path -LiteralPath (Join-Path $guard 'guard.mjs') -PathType Leaf)) { throw 'Missing guard entry point' }
$files += Get-Item -LiteralPath (Join-Path $expected 'app.asar')
$changed = foreach ($file in $files) {
    $relative = $file.FullName.Substring($expected.Length + 1)
    $live = Join-Path $actual $relative
    if (!(Test-Path -LiteralPath $live -PathType Leaf) -or
        (Get-FileHash -LiteralPath $live).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
        $relative
    }
}
if ($changed) { throw "Runtime differs from build (PID $($listener.Id)): $($changed -join ', ')" }

$origin = "http://127.0.0.1:$Port"
$request = @{ Headers = @{ Origin = $origin }; TimeoutSec = 10 }
$health = Invoke-RestMethod "$origin/api/system/health" @request
$state = Invoke-RestMethod "$origin/api/evolution/state" @request
$pages = Invoke-RestMethod "$origin/api/page/current" @request
if ($pages.ok -ne $true) { throw 'Page diagnostics failed' }
if ((Get-GuardListener).Id -ne $listener.Id) { throw 'Listener changed during verification' }
if ($health.ok -ne $true -or $state.ok -ne $true) { throw 'Guard diagnostics failed' }
$evolution = @($health.modules | Where-Object id -eq 'evolution')
if ($evolution.Count -ne 1) { throw 'Missing or duplicate evolution module' }
$file = Join-Path $env:APPDATA 'study-guard/data/evolution-state.json'
$samples = @()
if (Test-Path -LiteralPath $file) {
    $saved = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($saved.learnerVersion -ne $state.learnerVersion -or $saved.historyCount -ne $state.historyCount -or
        $saved.pendingEpisodes.Count -ne $state.pendingCount -or $saved.delayedEvaluations.Count -ne $state.delayedCount) {
        throw 'Live and persisted evolution snapshots differ. Retry after settlement.'
    }
    $samples = @($saved.settledEpisodes | Where-Object { $_.trained -eq $true })
    foreach ($episode in $samples) {
        if ($episode.windowStatus -ne 'measured' -or $episode.rewardVersion -ne $state.learnerVersion -or
            $null -eq $episode.gainedSec -or $episode.gainedSec -lt 0 -or $episode.gainedSec -gt 600 -or
            $episode.reward -ne [int]($episode.gainedSec -ge 180) -or
            (!$episode.isControl -and !($episode.delivery.delivered -and $episode.delivery.reason -eq 'dispatch_accepted'))) {
            throw 'Trained episode lacks valid measurement or delivery evidence'
        }
        $arm = @($state.byContext.($episode.contextKey) | Where-Object id -eq $episode.armId)
        if ($arm.Count -ne 1 -or $arm[0].pulls -lt 1) { throw 'Missing strategy update' }
        if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -lt $episode.startedAtMs + 21600000) {
            $queued = @($saved.delayedEvaluations | Where-Object episodeId -eq $episode.id)
            if ($queued.Count -ne 1 -or $queued[0].shortTermReward -ne $episode.reward) { throw 'Delayed review mismatch' }
        }
    }
} elseif ($state.historyCount -or $state.pendingCount) { throw 'Missing persisted evolution state' }
$pulls = ($state.globalArms | Measure-Object -Property pulls -Sum).Sum
if ($pulls -ne $state.historyCount -or $samples.Count -gt $pulls) { throw 'Strategy counts disagree with training history' }
$sinceStart = @($samples | Where-Object { $_.startedAtMs -ge ([DateTimeOffset]$listener.StartTime).ToUnixTimeMilliseconds() })
[pscustomobject]@{
    ListenerPID = $listener.Id
    MatchedFiles = $files.Count
    Trained = $state.historyCount
    VerifiedSinceStart = $sinceStart.Count
    ControlSinceStart = @($sinceStart | Where-Object isControl -eq $true).Count
    PageTracking = $pages.enabled
    BrowserSamples = $(foreach ($entry in $pages.byApp.PSObject.Properties) {
        if ($entry.Value -and $entry.Value.fresh -and $entry.Value.ageSec -ge 0) {
            "$($entry.Name) $($entry.Value.tier)"
        } else { "$($entry.Name) stale" }
    }) -join ', '
    Pending = $state.pendingCount
    Delayed = $state.delayedCount
    Unavailable = $state.unavailableCount
    Evolution = $evolution[0].detail
    Errors = ($health.modules | Where-Object status -eq 'error' | Select-Object -ExpandProperty id) -join ', '
}

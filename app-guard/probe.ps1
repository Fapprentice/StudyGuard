param(
    [ValidateSet('tree', 'renamed', 'snap')]
    [string]$What = 'tree',
    [switch]$Loop
)

$ErrorActionPreference = 'SilentlyContinue'

# 输出必须是 UTF-8，否则带中文的路径会变成乱码
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# ---------- 系统空闲时长（P/Invoke，失败则返回 0） ----------
$idleCode = @'
using System;
using System.Runtime.InteropServices;

public static class IdleProbe
{
    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO
    {
        public int cbSize;
        public int dwTime;
    }

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    public static int IdleMs()
    {
        try
        {
            LASTINPUTINFO l = new LASTINPUTINFO();
            l.cbSize = Marshal.SizeOf(typeof(LASTINPUTINFO));
            if (!GetLastInputInfo(ref l)) return 0;
            return (int)((uint)Environment.TickCount - (uint)l.dwTime);
        }
        catch { return 0; }
    }
}
'@

function Get-IdleMs {
    if (-not ('IdleProbe' -as [type])) {
        try { Add-Type -TypeDefinition $idleCode } catch { return 0 }
    }
    try { return [int][IdleProbe]::IdleMs() } catch { return 0 }
}

function Invoke-Probe([string]$Mode) {
    if ($Mode -eq 'tree') {
        $rows = [System.Collections.Generic.List[object]]::new()
        foreach ($p in (Get-CimInstance Win32_Process)) {
            $rows.Add([pscustomobject]@{
                id   = [int]$p.ProcessId
                ppid = [int]$p.ParentProcessId
                name = [string]$p.Name
            })
        }
        return (ConvertTo-Json -InputObject $rows.ToArray() -Compress -Depth 3)
    }

    if ($Mode -eq 'renamed') {
        $rows = [System.Collections.Generic.List[object]]::new()
        foreach ($p in (Get-Process)) {
            if ($p.MainWindowHandle -eq 0) { continue }
            $exePath = ''
            try { $exePath = [string]$p.Path } catch { continue }
            if ([string]::IsNullOrEmpty($exePath)) { continue }

            $orig = ''
            $prod = ''
            $comp = ''
            try {
                $v = (Get-Item -LiteralPath $exePath).VersionInfo
                $orig = [string]$v.OriginalFilename
                $prod = [string]$v.ProductName
                $comp = [string]$v.CompanyName
            } catch { }

            $rows.Add([pscustomobject]@{
                id    = [int]$p.Id
                name  = [string]$p.ProcessName
                path  = $exePath
                orig  = $orig
                prod  = $prod
                comp  = $comp
                title = [string]$p.MainWindowTitle
            })
        }
        return (ConvertTo-Json -InputObject $rows.ToArray() -Compress -Depth 3)
    }

    if ($Mode -eq 'snap') {
        $idleMs = Get-IdleMs
        $foreground = [IdleProbe]::GetForegroundWindow()
        [uint32]$foregroundPid = 0
        [void][IdleProbe]::GetWindowThreadProcessId($foreground, [ref]$foregroundPid)
        $rows = [System.Collections.Generic.List[object]]::new()
        foreach ($p in (Get-Process)) {
            if ($p.MainWindowHandle -eq 0 -and $p.Id -ne $foregroundPid) { continue }
            $exePath = ''
            try { $exePath = [string]$p.Path } catch { $exePath = '' }

            $prod = ''
            if ($exePath) {
                try { $prod = [string](Get-Item -LiteralPath $exePath).VersionInfo.ProductName } catch { }
            }

            $rows.Add([pscustomobject]@{
                id    = [int]$p.Id
                name  = [string]$p.ProcessName
                path  = $exePath
                prod  = $prod
                title = [string]$p.MainWindowTitle
                fg    = ($foregroundPid -ne 0 -and $p.Id -eq $foregroundPid)
            })
        }

        $obj = [pscustomobject]@{
            idle  = $idleMs
            procs = @($rows.ToArray())
        }
        return (ConvertTo-Json -InputObject $obj -Compress -Depth 4)
    }

    return 'null'
}

if ($Loop) {
    while ($null -ne ($line = [Console]::In.ReadLine())) {
        $cmd = $line.Trim()
        if (-not $cmd) { continue }
        if ($cmd -eq 'exit') { break }
        $out = Invoke-Probe $cmd
        if ([string]::IsNullOrEmpty($out)) { $out = 'null' }
        [Console]::Out.WriteLine($out)
        [Console]::Out.Flush()
    }
    exit 0
}

[Console]::Out.WriteLine((Invoke-Probe $What))
exit 0

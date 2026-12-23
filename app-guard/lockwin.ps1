param(
    [string]$AppName = "",
    [int]$Blocked = 0,
    [switch]$Focus,
    [switch]$Quota,
    [int]$Used = 0,
    [int]$Total = 0,
    [int]$Bonus = 0,
    [switch]$Test
)

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# ---------- 读配置 ----------
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDirCfg = if ($env:GUARD_DATA_DIR) { Join-Path $env:GUARD_DATA_DIR 'config.json' } else { '' }
$cfgPath = if ($dataDirCfg -and (Test-Path $dataDirCfg)) { $dataDirCfg } else { Join-Path $dir 'config.json' }
try {
    $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
} catch {
    $cfg = $null
}

$expectedHash = ''
if ($cfg -and $cfg.passwordHash) { $expectedHash = ([string]$cfg.passwordHash).ToLower() }
$maxAttempts = 3
if ($cfg -and $cfg.maxAttempts) { $maxAttempts = [int]$cfg.maxAttempts }

if ($expectedHash -eq '' -and -not $Test) {
    # 没设密码 → 直接放行，由调用方提示
    [Console]::Out.WriteLine('NO_PASS')
    exit 2
}

# ---------- 密码校验（兼容 pbkdf2$ 与旧版 SHA-256） ----------
function Test-Password([string]$text, [string]$stored) {
    if ([string]::IsNullOrEmpty($stored)) { return $false }
    if ($stored.StartsWith('pbkdf2$')) {
        $parts = $stored.Split('$')
        if ($parts.Length -ne 4) { return $false }
        $iters = [int]$parts[1]
        $saltBytes = [System.Text.Encoding]::UTF8.GetBytes($parts[2])
        $pbkdf2 = New-Object System.Security.Cryptography.Rfc2898DeriveBytes(
            [System.Text.Encoding]::UTF8.GetBytes($text),
            $saltBytes,
            $iters,
            [System.Security.Cryptography.HashAlgorithmName]::SHA256
        )
        try {
            $derived = $pbkdf2.GetBytes(32)
            $hex = (($derived | ForEach-Object { $_.ToString('x2') }) -join '')
            return ($hex -eq $parts[3].ToLower())
        } finally {
            $pbkdf2.Dispose()
        }
    }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
        $h = $sha.ComputeHash($bytes)
        $hex = (($h | ForEach-Object { $_.ToString('x2') }) -join '')
        return ($hex -eq $stored.ToLower())
    } finally {
        $sha.Dispose()
    }
}

# ---------- 界面 ----------
$bg      = [System.Drawing.Color]::FromArgb(229, 235, 255)
$card    = [System.Drawing.Color]::FromArgb(248, 250, 255)
$fg      = [System.Drawing.Color]::FromArgb(32, 33, 51)
$sub     = [System.Drawing.Color]::FromArgb(82, 96, 125)
$accent  = [System.Drawing.Color]::FromArgb(56, 73, 166)
$danger  = [System.Drawing.Color]::FromArgb(176, 43, 72)

$form = New-Object System.Windows.Forms.Form
$form.Text            = 'App Guard'
$form.Size            = New-Object System.Drawing.Size(440, 300)
$form.StartPosition    = 'CenterScreen'
$form.FormBorderStyle  = 'FixedDialog'
$form.MaximizeBox      = $false
$form.MinimizeBox      = $false
$form.TopMost          = $true
$form.BackColor        = $bg
$form.ForeColor        = $fg
$form.Font             = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)

$panel = New-Object System.Windows.Forms.Panel
$panel.Size      = New-Object System.Drawing.Size(392, 214)
$panel.Location  = New-Object System.Drawing.Point(16, 22)
$panel.BackColor = $card
$form.Controls.Add($panel)

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text      = '应用已锁定'
$lblTitle.Font      = New-Object System.Drawing.Font('Microsoft YaHei UI', 17, [System.Drawing.FontStyle]::Bold)
$lblTitle.ForeColor = $fg
$lblTitle.AutoSize  = $false
$lblTitle.TextAlign = 'MiddleCenter'
$lblTitle.Size      = New-Object System.Drawing.Size(392, 40)
$lblTitle.Location  = New-Object System.Drawing.Point(0, 22)
$panel.Controls.Add($lblTitle)

$lblApp = New-Object System.Windows.Forms.Label
$lblApp.Text      = $AppName
$lblApp.Font      = New-Object System.Drawing.Font('Microsoft YaHei UI', 11)
$lblApp.ForeColor = $accent
$lblApp.AutoSize  = $false
$lblApp.TextAlign = 'MiddleCenter'
$lblApp.Size      = New-Object System.Drawing.Size(392, 26)
$lblApp.Location  = New-Object System.Drawing.Point(0, 64)
$panel.Controls.Add($lblApp)

$lblHint = New-Object System.Windows.Forms.Label
$lblHint.Text      = '输入密码解锁，解锁后可用一段时间'
$lblHint.Font      = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$lblHint.ForeColor = $sub
$lblHint.AutoSize  = $false
$lblHint.TextAlign = 'MiddleCenter'
$lblHint.Size      = New-Object System.Drawing.Size(392, 22)
$lblHint.Location  = New-Object System.Drawing.Point(0, 90)
$panel.Controls.Add($lblHint)

$txtPass = New-Object System.Windows.Forms.TextBox
$txtPass.UseSystemPasswordChar = $true
$txtPass.Font        = New-Object System.Drawing.Font('Microsoft YaHei UI', 12)
$txtPass.BorderStyle = 'FixedSingle'
$txtPass.BackColor   = [System.Drawing.Color]::FromArgb(231, 236, 250)
$txtPass.ForeColor   = $fg
$txtPass.Size        = New-Object System.Drawing.Size(300, 30)
$txtPass.Location    = New-Object System.Drawing.Point(46, 118)
$panel.Controls.Add($txtPass)

$btn = New-Object System.Windows.Forms.Button
$btn.Text      = '解  锁'
$btn.Font      = New-Object System.Drawing.Font('Microsoft YaHei UI', 11, [System.Drawing.FontStyle]::Bold)
$btn.FlatStyle = 'Flat'
$btn.FlatAppearance.BorderSize = 0
$btn.BackColor = $accent
$btn.ForeColor = [System.Drawing.Color]::White
$btn.Size      = New-Object System.Drawing.Size(300, 34)
$btn.Location  = New-Object System.Drawing.Point(46, 156)
$btn.Cursor    = 'Hand'
$panel.Controls.Add($btn)

$lblErr = New-Object System.Windows.Forms.Label
$lblErr.Text      = ''
$lblErr.Font      = New-Object System.Drawing.Font('Microsoft YaHei UI', 9)
$lblErr.ForeColor = $danger
$lblErr.AutoSize  = $false
$lblErr.TextAlign = 'MiddleCenter'
$lblErr.Size      = New-Object System.Drawing.Size(392, 20)
$lblErr.Location  = New-Object System.Drawing.Point(0, 194)
$panel.Controls.Add($lblErr)

$script:attempts = 0
$script:ok       = $false

$tryUnlock = {
    $pwd = $txtPass.Text
    if ($pwd -eq '') {
        $lblErr.Text = '请输入密码'
        return
    }
    if (Test-Password $pwd $expectedHash) {
        $script:ok = $true
        $form.Close()
    } else {
        $script:attempts++
        $left = $maxAttempts - $script:attempts
        if ($left -le 0) {
            $lblErr.Text = '密码错误次数过多，已关闭'
            Start-Sleep -Milliseconds 700
            $form.Close()
        } else {
            $lblErr.Text = "密码错误，还可尝试 $left 次"
            $txtPass.Text = ''
            $txtPass.Focus()
        }
    }
}

$btn.Add_Click($tryUnlock)
$txtPass.Add_KeyDown({
    param($sender, $e)
    if ($e.KeyCode -eq [System.Windows.Forms.Keys]::Enter) {
        $e.SuppressKeyPress = $true
        & $tryUnlock
    }
    if ($e.KeyCode -eq [System.Windows.Forms.Keys]::Escape) {
        $e.SuppressKeyPress = $true
        $form.Close()
    }
})

$form.Add_Shown({ $txtPass.Focus() })

if ($Quota) {
    # 月度池用尽：密码通过后向本月额度池加时
    $lblTitle.Text = '本月额度已用完'
    $lblTitle.ForeColor = $danger
    $lblApp.Text = if ($Total -gt 0) { "已用 $Used 分钟 / 共 $Total 分钟" } else { $AppName }
    $lblApp.ForeColor = $sub
    if ($Bonus -gt 0) {
        $lblHint.Text = "输入密码可加时 $Bonus 分钟"
    } else {
        $lblHint.Text = '非白名单应用本月额度用完'
        $txtPass.Enabled = $false
        $btn.Enabled = $false
        $btn.Text = '等待重置'
        $btn.BackColor = [System.Drawing.Color]::FromArgb(60, 66, 80)
        $lblErr.Text = '学习可兑换额度，或等下月重置'
        $timerQ = New-Object System.Windows.Forms.Timer
        $timerQ.Interval = 3000
        $timerQ.Add_Tick({ $timerQ.Stop(); $form.Close() })
        $form.Add_Shown({ $timerQ.Start() })
        [void]$form.ShowDialog()
        $form.Dispose()
        [Console]::Out.WriteLine('NOBONUS')
        exit 3
    }
}

if ($Test) {
    [Console]::Out.WriteLine('UI_OK')
    $form.Dispose()
    exit 0
}

if ($Focus) {
    # 专注时段：不提供解锁入口，倒计时自动关闭
    $lblTitle.Text = '专注时段'
    $lblTitle.ForeColor = $accent
    $lblHint.Text = '专注期间不提供解锁'
    $lblHint.ForeColor = $danger
    $lblErr.Text = '到点会自动放开，先去学'
    $txtPass.Enabled = $false
    $btn.Enabled = $false
    $btn.Text = '专注中'
    $btn.BackColor = [System.Drawing.Color]::FromArgb(60, 66, 80)
    $timer2 = New-Object System.Windows.Forms.Timer
    $timer2.Interval = 3000
    $timer2.Add_Tick({ $timer2.Stop(); $form.Close() })
    $form.Add_Shown({ $timer2.Start() })
    [void]$form.ShowDialog()
    $form.Dispose()
    [Console]::Out.WriteLine('FOCUS')
    exit 4
}

if ($Blocked -gt 0) {
    # 今日额度已用完：不给输入，倒计时自动关闭
    $lblHint.Text = "今日解锁次数已用完（$Blocked 次）"
    $lblHint.ForeColor = $danger
    $lblErr.Text = '明天再来，或者现在去学点东西'
    $txtPass.Enabled = $false
    $btn.Enabled = $false
    $btn.Text = '已锁定'
    $btn.BackColor = [System.Drawing.Color]::FromArgb(60, 66, 80)
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = 3000
    $timer.Add_Tick({ $timer.Stop(); $form.Close() })
    $form.Add_Shown({ $timer.Start() })
    [void]$form.ShowDialog()
    $form.Dispose()
    [Console]::Out.WriteLine('BLOCKED')
    exit 3
}

[void]$form.ShowDialog()
$form.Dispose()

if ($script:ok) {
    [Console]::Out.WriteLine('OK')
    exit 0
}
[Console]::Out.WriteLine('DENIED')
exit 1

param(
    [ValidateSet('tree', 'renamed', 'snap')]
    [string]$What = 'tree'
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

if ($What -eq 'tree') {
    # 全部进程的 PID / 父 PID / 进程名，用于构建进程树
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($p in (Get-CimInstance Win32_Process)) {
        $rows.Add([pscustomobject]@{
            id   = [int]$p.ProcessId
            ppid = [int]$p.ParentProcessId
            name = [string]$p.Name
        })
    }
    ConvertTo-Json -InputObject $rows.ToArray() -Compress -Depth 3
    exit 0
}

if ($What -eq 'renamed') {
    # 只取有可见主窗口的进程，读 exe 版本信息，用于识别改名绕过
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
    ConvertTo-Json -InputObject $rows.ToArray() -Compress -Depth 3
    exit 0
}

if ($What -eq 'snap') {
    # 额度模式用：有窗口的进程 + 系统空闲毫秒数
    # path 取不到（提权进程）时仍返回该行，由 Node 侧按进程名判断
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($p in (Get-Process)) {
        if ($p.MainWindowHandle -eq 0) { continue }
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
        })
    }

    $obj = [pscustomobject]@{
        idle  = (Get-IdleMs)
        procs = @($rows.ToArray())
    }
    ConvertTo-Json -InputObject $obj -Compress -Depth 4
    exit 0
}

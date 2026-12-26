<#
.SYNOPSIS
  Create (or replace) the desktop shortcut that opens AI Usage Monitor without any console window.

.DESCRIPTION
  The shortcut runs `pythonw.exe -m ai_usage_monitor launch --browser chrome` from the backend environment:
  pythonw has no console, so no PowerShell / Windows Terminal window appears. The launcher starts the
  backend only if this app's verified instance is not already running, then opens the dashboard.
  An existing shortcut with the same name is replaced.
#>
[CmdletBinding()]
param(
    [string]$Name = 'AI Usage Monitor'
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $repo 'backend'
$pythonw = Join-Path $backend '.venv\Scripts\pythonw.exe'
$icon = Join-Path $repo 'frontend\public\app.ico'

if (-not (Test-Path $pythonw)) {
    Write-Error "Backend environment not found at $pythonw. Run 'uv sync' in $backend first."
    exit 1
}

$desktop = [Environment]::GetFolderPath('Desktop')
$path = Join-Path $desktop "$Name.lnk"
$shell = New-Object -ComObject WScript.Shell
if (Test-Path $path) {
    # Report what is replaced so it can be recreated by hand if needed.
    $old = $shell.CreateShortcut($path)
    Write-Host "Replacing: $($old.TargetPath) $($old.Arguments)"
}
$link = $shell.CreateShortcut($path)
$link.TargetPath = $pythonw
$link.Arguments = '-m ai_usage_monitor launch --browser chrome'
$link.WorkingDirectory = $backend
$link.IconLocation = "$icon,0"
$link.Description = 'AI Usage Monitor - Chrome dashboard for local Codex and Claude usage'
$link.WindowStyle = 7
$link.Save()

# Ask Explorer to drop cached icons so a re-created shortcut shows the app icon immediately.
Add-Type -Namespace AIUsageMonitor -Name Shell -MemberDefinition @'
[DllImport("shell32.dll")]
public static extern void SHChangeNotify(int eventId, uint flags, System.IntPtr item1, System.IntPtr item2);
'@
[AIUsageMonitor.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)  # SHCNE_ASSOCCHANGED
Write-Host "Shortcut ready: $path"

<#
.SYNOPSIS
  Build dist\AI-Usage-Monitor.exe: one file that needs neither Python nor Node.js on the target PC.

.DESCRIPTION
  Builds the dashboard, then packages it with the backend through PyInstaller (dependency group `build`,
  versions fixed in backend\uv.lock). Only build\ and dist\ in the repository are written; no usage data,
  logs or settings of this PC are included. The result is not code-signed.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

function Invoke-Step([string]$Folder, [string]$Program, [string[]]$Arguments) {
    Push-Location (Join-Path $repo $Folder)
    try {
        & $Program @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$Program $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
}

# npm.cmd: the npm.ps1 shim is blocked where PowerShell scripts are not allowed.
if (-not (Test-Path (Join-Path $repo 'frontend\node_modules'))) {
    Invoke-Step 'frontend' 'npm.cmd' @('ci')
}
Invoke-Step 'frontend' 'npm.cmd' @('run', 'build')
Invoke-Step 'backend' 'uv' @(
    'run', '--locked', '--group', 'build', 'pyinstaller', '..\packaging\ai-usage-monitor.spec',
    '--noconfirm', '--clean', '--distpath', '..\dist', '--workpath', '..\build'
)

$exe = Get-Item (Join-Path $repo 'dist\AI-Usage-Monitor.exe')
Write-Host ("Built {0} ({1:N1} MB)" -f $exe.FullName, ($exe.Length / 1MB))

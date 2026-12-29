<#
.SYNOPSIS
  Start the AI Usage Monitor backend (if this app's instance is not already running) and open the dashboard.

.DESCRIPTION
  Identity is verified through the instance file and /api/v1/health; a PID or an occupied port is never
  treated as proof, and no process is ever terminated. Closing the last dashboard window stops the
  collector and exits the backend after a short reconnect grace period.
#>
[CmdletBinding()]
param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'AIUsageMonitor-CC'),
    [int]$Port = 8000,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $repo 'backend'
# pythonw.exe has no console window (Windows Terminal cannot pop up an empty tab).
$python = Join-Path $backend '.venv\Scripts\pythonw.exe'
$instanceFile = Join-Path $DataDir 'instance.json'

function Get-Health([int]$p) {
    try {
        return Invoke-RestMethod -Uri "http://127.0.0.1:$p/api/v1/health" -TimeoutSec 2 -UseBasicParsing
    } catch {
        return $null
    }
}

function Open-Dashboard([int]$p) {
    if ($NoBrowser) { return }
    # Share the windowless launcher's browser selection, instance validation and fresh-document URL.
    $openArguments = @('-m', 'ai_usage_monitor', '--data-dir', "`"$DataDir`"", 'launch', '--port', "$p", '--browser', 'chrome')
    Start-Process -FilePath $python -ArgumentList $openArguments -WorkingDirectory $backend -WindowStyle Hidden | Out-Null
}

# 1. Already running? Trust it only if the health endpoint reports the instance recorded in our data dir.
if (Test-Path $instanceFile) {
    $info = Get-Content $instanceFile -Raw | ConvertFrom-Json
    $health = Get-Health ([int]$info.port)
    if ($health -and $health.app -eq 'ai-usage-monitor' -and $health.instance_id -eq $info.instance_id) {
        Write-Host "AI Usage Monitor is already running (instance $($info.instance_id), port $($info.port))."
        Open-Dashboard ([int]$info.port)
        exit 0
    }
}

# 2. Never take over a port used by something else.
function Test-PortBusy([int]$p) {
    return [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)
}
if (Test-PortBusy $Port) {
    if ($PSBoundParameters.ContainsKey('Port')) {
        Write-Error "Port $Port is already used by another program (not this app's instance). Choose another one with -Port."
        exit 1
    }
    $free = 8001..8020 | Where-Object { -not (Test-PortBusy $_) } | Select-Object -First 1
    if (-not $free) {
        Write-Error 'Ports 8000-8020 are all in use. Choose a free one with -Port.'
        exit 1
    }
    Write-Host "Port $Port is used by another program; using port $free instead."
    $Port = $free
}

if (-not (Test-Path $python)) {
    Write-Error "Backend environment not found at $python. Run 'uv sync' in $backend first."
    exit 1
}
if (-not (Test-Path (Join-Path $repo 'frontend\dist\index.html'))) {
    Write-Warning "Dashboard is not built (frontend\dist). Run 'npm install' and 'npm run build' in frontend; the API still starts."
}

# 3. Start detached; the single-instance lock inside the backend prevents a duplicate collector.
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
$arguments = @('-m', 'ai_usage_monitor', '--data-dir', "`"$DataDir`"", 'serve', '--port', "$Port")
Start-Process -FilePath $python -ArgumentList $arguments -WorkingDirectory $backend -WindowStyle Hidden | Out-Null

$deadline = (Get-Date).AddSeconds(45)
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $health = Get-Health $Port
    if ($health -and $health.app -eq 'ai-usage-monitor') {
        Write-Host "AI Usage Monitor started on http://127.0.0.1:$Port (instance $($health.instance_id))."
        Open-Dashboard $Port
        exit 0
    }
}
Write-Error "The backend did not answer within 45 seconds. Another backend may already hold this data directory."
exit 1

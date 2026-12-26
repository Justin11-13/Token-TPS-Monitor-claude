<#
.SYNOPSIS
  Fully exit the AI Usage Monitor backend that owns the given data directory.

.DESCRIPTION
  Asks the backend to shut down through its own API after verifying its instance identity. It never
  kills a process by PID or port, so other programs (and other builds of this app) are never touched.
#>
[CmdletBinding()]
param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'AIUsageMonitor-CC')
)

$ErrorActionPreference = 'Stop'
$instanceFile = Join-Path $DataDir 'instance.json'
if (-not (Test-Path $instanceFile)) {
    Write-Host 'AI Usage Monitor is not running for this data directory.'
    exit 0
}
$info = Get-Content $instanceFile -Raw | ConvertFrom-Json
$base = "http://127.0.0.1:$($info.port)/api/v1"
try {
    $health = Invoke-RestMethod -Uri "$base/health" -TimeoutSec 2 -UseBasicParsing
} catch {
    Write-Host 'No backend answers for the recorded instance; nothing to stop.'
    exit 0
}
if ($health.app -ne 'ai-usage-monitor' -or $health.instance_id -ne $info.instance_id) {
    Write-Error "Port $($info.port) answers, but not as instance $($info.instance_id). Refusing to stop it."
    exit 1
}
Invoke-RestMethod -Method Post -Uri "$base/system/shutdown" -Headers @{ 'X-AIUM-Client' = 'dashboard' } -TimeoutSec 5 -UseBasicParsing | Out-Null
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    try {
        Invoke-RestMethod -Uri "$base/health" -TimeoutSec 1 -UseBasicParsing | Out-Null
    } catch {
        Write-Host 'AI Usage Monitor stopped.'
        exit 0
    }
}
Write-Error 'The backend did not exit within 20 seconds.'
exit 1

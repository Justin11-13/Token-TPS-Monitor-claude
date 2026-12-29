# Windows PowerShell 5.1+. Run in a fresh process as documented in README.
[CmdletBinding()]
param(
    [switch]$SetupOnly,
    [switch]$NoBrowser,
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'AIUsageMonitor-CC')
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$tools = Join-Path $env:LOCALAPPDATA 'AIUsageMonitor-CC\tools'

function Install-PortableTool($Name, $Url, $Hash, $Executable) {
    $target = Join-Path $tools $Name
    $binary = Join-Path $target $Executable
    if (Test-Path -LiteralPath $binary -PathType Leaf) { return $binary }

    Write-Host "Downloading $Name..."
    $stage = Join-Path $tools ([guid]::NewGuid().ToString())
    New-Item -ItemType Directory -Path $stage -Force | Out-Null
    $zip = Join-Path $stage 'download.zip'
    $unpacked = Join-Path $stage 'unpacked'
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $zip
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $Hash) {
        throw "SHA256 mismatch for $Name. Download was not installed."
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $unpacked)
    if (!(Test-Path -LiteralPath (Join-Path $unpacked $Executable))) { throw "Invalid archive for $Name" }
    [System.IO.Directory]::Move($unpacked, $target)
    Remove-Item -LiteralPath $zip
    Remove-Item -LiteralPath $stage
    return $binary
}

function Invoke-SetupStep($Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command $Arguments failed (exit $LASTEXITCODE)." }
}

$uv = (Get-Command uv.exe -ErrorAction SilentlyContinue).Source
if (!$uv -or ((& $uv --version) -notmatch '^uv (\d+\.\d+\.\d+)' ) -or [version]$Matches[1] -lt [version]'0.14.0') {
    $uv = Install-PortableTool 'uv-0.14.0' 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip' '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f' 'uv.exe'
}
$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if ($node) {
    $version = [version]((& $node -v).TrimStart('v'))
    $npm = Join-Path (Split-Path $node) 'npm.cmd'
}
if (!$node -or !(Test-Path -LiteralPath $npm) -or !(
    ($version.Major -eq 22 -and $version -ge [version]'22.22.2') -or
    ($version.Major -eq 24 -and $version -ge [version]'24.15.0') -or $version.Major -ge 26
)) {
    $npm = Install-PortableTool 'node-24.24.0' 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip' '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' 'node-v24.24.0-win-x64\npm.cmd'
}

Push-Location -LiteralPath (Join-Path $PSScriptRoot 'backend')
try {
    $env:UV_PYTHON_DOWNLOADS = 'automatic'
    $env:UV_PROJECT_ENVIRONMENT = Join-Path $PWD.Path '.venv'
    Invoke-SetupStep $uv @('sync', '--locked', '--python', '3.12')
    Invoke-SetupStep '.\.venv\Scripts\python.exe' @('-m', 'ai_usage_monitor', '--help') | Out-Null
} finally { Pop-Location }

Push-Location -LiteralPath (Join-Path $PSScriptRoot 'frontend')
try {
    $env:Path = "$(Split-Path $npm);$env:Path"
    Invoke-SetupStep $npm @('ci', '--include=dev', '--no-audit', '--no-fund')
    Invoke-SetupStep $npm @('run', 'build')
    if (!(Test-Path -LiteralPath 'dist\index.html')) { throw 'Dashboard build missing.' }
} finally { Pop-Location }

Write-Host 'AI Usage Monitor setup complete.'
if (!$SetupOnly) {
    & (Join-Path $PSScriptRoot 'scripts\start.ps1') -DataDir $DataDir -NoBrowser:$NoBrowser
}

# VATSIM Remote setup for Windows. Safe to run again at any time.
# Everything it does is listed on screen, and it asks before installing anything.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$root = $PSScriptRoot
$server = Join-Path $root 'app\server.mjs'

function Step($text) { Write-Host ''; Write-Host $text -ForegroundColor Cyan }
function Good($text) { Write-Host "  OK  $text" -ForegroundColor Green }
function Halt($text) { Write-Host "  STOP  $text" -ForegroundColor Yellow; exit 1 }
function Confirm-Yes($text) { return (Read-Host "  $text (Y/N)") -match '^[Yy]' }

# ---------------------------------------------------------------- 1. Node.js
Step '1 of 5  Node.js'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { Halt 'Node.js was not found. Run:  winget install -e --id OpenJS.NodeJS.LTS   then open a new PowerShell window and run Setup again.' }
$nodeVersion = [version]((& $node.Source --version).TrimStart('v'))
if ($nodeVersion -lt [version]'20.12.0') { Halt "Node.js $nodeVersion is too old. Run:  winget install -e --id OpenJS.NodeJS.LTS   then open a new PowerShell window and run Setup again." }
Good "Node.js $nodeVersion"

# ---------------------------------------------------------------- 2. Handoff
Step '2 of 5  Handoff plugin for vPilot'
$vpilot = Get-ItemProperty 'HKCU:\Software\vPilot' -ErrorAction SilentlyContinue
if (-not $vpilot -or -not $vpilot.Install_Dir) { Halt 'vPilot was not found. Install and open vPilot once, then run Setup again.' }
$dll = Join-Path $vpilot.Install_Dir 'Plugins\Handoff.Plugin.dll'
function Get-HandoffVersion {
    if (-not (Test-Path $dll)) { return $null }
    if ((Get-Item $dll).VersionInfo.ProductVersion -match '^(\d+\.\d+\.\d+)') { return [version]$Matches[1] }
    return $null
}
$installed = Get-HandoffVersion
if (-not $installed -or $installed -lt [version]'0.8.0') {
    $release = Invoke-RestMethod 'https://api.github.com/repos/sushiat/vpilot-handoff/releases/latest' -Headers @{ 'User-Agent' = 'VATSIM-Remote-Setup' }
    $asset = $release.assets | Where-Object { $_.name -match '^Handoff-Setup-v[\d.]+\.exe$' } | Select-Object -First 1
    if (-not $asset) { Halt 'The Handoff installer was not found in the latest release. Get it from https://github.com/sushiat/vpilot-handoff/releases' }
    if ($asset.digest -notmatch '^sha256:([0-9a-f]{64})$') { Halt 'GitHub gave no checksum for the Handoff installer, so it was not downloaded.' }
    $expected = $Matches[1]
    $megabytes = [math]::Round($asset.size / 1MB, 1)
    Write-Host "  Needed: $($asset.name) ($megabytes MB) from github.com/sushiat/vpilot-handoff"
    if (-not (Confirm-Yes 'Download and install it?')) { Halt 'Handoff is required. Run Setup again when you are ready.' }
    while (Get-Process vPilot -ErrorAction SilentlyContinue) { Read-Host '  Close vPilot (this ends any VATSIM session), then press Enter' | Out-Null }
    $file = Join-Path $env:TEMP $asset.name
    Invoke-WebRequest $asset.browser_download_url -OutFile $file -UseBasicParsing
    if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $expected) { Remove-Item $file; Halt 'The download did not match its checksum and was deleted.' }
    Start-Process $file -Wait
    $installed = Get-HandoffVersion
    if (-not $installed) { Halt 'Handoff was not installed. Run Setup again.' }
    if ($installed -lt [version]'0.8.0') { Halt "Handoff $installed does not support disconnecting. Version 0.8.0 or newer is needed." }
}
Good "Handoff $installed"

# ---------------------------------------------------------------- 3. Tailscale
Step '3 of 5  Tailscale'
$tailscale = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
if (-not (Test-Path $tailscale)) {
    if (-not (Confirm-Yes 'Tailscale is not installed. Install it with winget?')) { Halt 'Tailscale is required. Run Setup again when you are ready.' }
    winget install -e --id Tailscale.Tailscale
    if (-not (Test-Path $tailscale)) { Halt 'Tailscale was not installed. Get it from https://tailscale.com/download and run Setup again.' }
}
function Get-TailscaleState {
    try { return (& $tailscale status --json | Out-String | ConvertFrom-Json) } catch { return $null }
}
$ts = Get-TailscaleState
if (-not $ts -or $ts.BackendState -ne 'Running') {
    Write-Host '  Sign in to Tailscale in the browser. Use the same account on your iPhone.'
    & $tailscale up
    $ts = Get-TailscaleState
}
if (-not $ts -or $ts.BackendState -ne 'Running') { Halt 'Tailscale is not signed in yet. Sign in from its icon near the clock, then run Setup again.' }
Good "Signed in as $($ts.Self.HostName)"

# ---------------------------------------------------------------- 4. Private address
Step '4 of 5  Private address for your iPhone'
$current = (& $tailscale serve status --json | Out-String)
if ($current -match ':443"' -and $current -notmatch '127\.0\.0\.1:48800') { Halt 'Tailscale Serve is already used by another app on this PC. Nothing was changed.' }
Write-Host '  If a link appears, open it and turn on HTTPS. Leave Funnel off.'
& $tailscale serve --bg 48800
if ($LASTEXITCODE -ne 0) { Halt 'Tailscale Serve could not be turned on. Read the message above, then run Setup again.' }
Good "https://$($ts.Self.DNSName.TrimEnd('.'))  (only your Tailscale devices can open it)"

# ---------------------------------------------------------------- 5. Start
Step '5 of 5  VATSIM Remote'
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($server) } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('Desktop'))) {
    $link = $shell.CreateShortcut((Join-Path $folder 'VATSIM Remote.lnk'))
    $link.TargetPath = $node.Source
    $link.Arguments = '"' + $server + '"'
    $link.WorkingDirectory = $root
    $link.WindowStyle = 7
    $link.Save()
}
Start-Process (Join-Path ([Environment]::GetFolderPath('Desktop')) 'VATSIM Remote.lnk')
Start-Sleep -Seconds 2
Good 'Running in a minimised window. It also starts when you sign in to Windows.'
Start-Process 'http://127.0.0.1:48801'
Write-Host ''
Write-Host 'Setup is done. Start vPilot, then follow the three steps on the page that just opened.' -ForegroundColor Green

# Installs, updates and uninstalls the real installer on a real Windows machine (used by GitHub Actions).
# It changes the current user's installation, so don't run it on a PC where you use VATSIM Remote.
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This test is only for GitHub Actions.' }
$app = "$env:LOCALAPPDATA\Programs\VATSIM Remote"
$data = "$env:LOCALAPPDATA\VATSIM-Remote"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\VATSIM-Remote'
$version = (Get-Content "$PSScriptRoot\..\package.json" -Raw | ConvertFrom-Json).version
function Check($what, $ok) { if (-not $ok) { throw "FAILED: $what" }; Write-Host "ok  $what" }
function Wait-Page {
    foreach ($i in 1..60) { try { return Invoke-RestMethod http://127.0.0.1:48801/api/state } catch { Start-Sleep 1 } }
    throw 'FAILED: the setup page did not open'
}
function Wait-Gone { foreach ($i in 1..30) { if (-not (Get-Process 'VATSIM Remote' -ErrorAction SilentlyContinue)) { return $true }; Start-Sleep 1 }; return $false }

$p = Start-Process $Setup '/S' -Wait -PassThru
Check 'installs silently' ($p.ExitCode -eq 0)
Check 'program files' ((Test-Path "$app\VATSIM Remote.exe") -and (Test-Path "$app\runtime\node.exe") -and (Test-Path "$app\app\server.mjs"))
Check 'desktop shortcut' (Test-Path "$([Environment]::GetFolderPath('Desktop'))\VATSIM Remote.lnk")
Check 'Start Menu shortcut' (Test-Path "$([Environment]::GetFolderPath('Programs'))\VATSIM Remote.lnk")
Check 'starts with Windows' ((Get-ItemProperty $run).'VATSIM Remote' -like '*--background')
Check 'listed in Windows Settings' ((Get-ItemProperty $entry).DisplayVersion -eq $version)

Start-Process "$app\VATSIM Remote.exe" '--background'
$state = Wait-Page
Check 'service runs' ($state.version -eq $version)
Check 'only this PC can reach it' (-not (Get-NetTCPConnection -LocalPort 48800, 48801 -State Listen | Where-Object LocalAddress -ne '127.0.0.1'))
$before = (Get-Content "$data\settings.json" -Raw | ConvertFrom-Json).deviceId

Get-Process node -ErrorAction SilentlyContinue | Where-Object Path -like "$app*" | Stop-Process -Force
Start-Sleep 2; $null = Wait-Page
Check 'service restarts by itself' $true

# Not -Wait: that would also wait for the app the installer starts, which never closes.
$p = Start-Process $Setup '/S', '/UPDATE' -PassThru
$null = $p.Handle
Check 'update finishes' ($p.WaitForExit(120000))
Check 'updates while running' ($p.ExitCode -eq 0)
$null = Wait-Page
Check 'settings survive an update' ((Get-Content "$data\settings.json" -Raw | ConvertFrom-Json).deviceId -eq $before)

Start-Process "$app\VATSIM Remote.exe" '--quit' -Wait
Check 'quits cleanly' (Wait-Gone)
Start-Sleep 2
Check 'leaves nothing running' (-not (Get-Process node -ErrorAction SilentlyContinue | Where-Object Path -like "$app*"))

Start-Process "$app\Uninstall.exe" '/S' -Wait
foreach ($i in 1..30) { if (Test-Path $entry) { Start-Sleep 1 } }
Start-Sleep 3
Check 'uninstalls' (-not (Test-Path "$app\VATSIM Remote.exe") -and -not (Test-Path $entry) -and -not (Get-ItemProperty $run).'VATSIM Remote')
Check 'keeps settings unless asked' (Test-Path "$data\settings.json")

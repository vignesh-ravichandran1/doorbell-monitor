# Restarts the background recorder so it runs the code now in this folder (needs admin;
# restart-recorder.bat asks for it). Stops it cleanly first, like stop-recorder.bat, then starts
# the "Doorbell recorder" boot task again and waits until the new recorder is running.
# Unlike start-at-boot.bat it changes no settings and never waits for a key, so it can be run
# unattended:  powershell -ExecutionPolicy Bypass -File windows\restart-recorder.ps1
$ErrorActionPreference = 'Stop'
$App = Split-Path -Parent $PSScriptRoot
$Name = 'Doorbell recorder'
$StopFile = Join-Path $App 'logs\stop-request'
$StateFile = Join-Path $App 'logs\state.json'

$task = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
if (-not $task) {
  Write-Host "  The '$Name' task isn't set up. Run windows\start-at-boot.bat once." -ForegroundColor Yellow
  exit 1
}
$before = try { (Get-Content $StateFile -Raw | ConvertFrom-Json).startedAt } catch { $null }

if ($task.State -eq 'Running') {
  # The recorder checks for this file every 2 seconds and exits with code 3, which also ends
  # start-doorbell.bat's restart loop, so the task stops.
  New-Item -ItemType Directory -Force (Split-Path $StopFile) | Out-Null
  Set-Content -Path $StopFile -Value 'restarting (restart-recorder.ps1)' -Encoding ascii
  Write-Host '  Stopping the recorder...'
  for ($i = 0; $i -lt 30 -and (Get-ScheduledTask -TaskName $Name).State -eq 'Running'; $i++) { Start-Sleep 2 }
  if ((Get-ScheduledTask -TaskName $Name).State -eq 'Running') {
    Write-Host '  It did not stop within a minute; stopping the task.' -ForegroundColor Yellow
    Stop-ScheduledTask -TaskName $Name
    Start-Sleep 3
    Remove-Item $StopFile -ErrorAction SilentlyContinue
  }
}

Start-ScheduledTask -TaskName $Name
Write-Host '  Starting it again...'
# Running again once logs\state.json names a new start (written as the recorder starts).
for ($i = 0; $i -lt 45; $i++) {
  Start-Sleep 2
  $state = try { Get-Content $StateFile -Raw | ConvertFrom-Json } catch { $null }
  if ($state -and $state.startedAt -ne $before) {
    Write-Host "  [OK] Recorder restarted (pid $($state.pid)). Log: windows\watch-log.bat" -ForegroundColor Green
    exit 0
  }
}
Write-Host '  The recorder has not started after 90 seconds. Check logs\recorder-*.log.' -ForegroundColor Red
exit 1

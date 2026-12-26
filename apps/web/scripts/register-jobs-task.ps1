<#
.SYNOPSIS
  Registers (or removes) the Windows Task Scheduler task that runs Vantique Properties background jobs.

    MMR Jobs   every 5 minutes   scripts/jobs.ts   (email outbox; daily database backup; optional off-site copy)

  On a PM2 server use the "mmr-jobs" app in ecosystem.config.cjs instead. Logs: backups\jobs-task.log (overwritten each run).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\register-jobs-task.ps1
  powershell -ExecutionPolicy Bypass -File scripts\register-jobs-task.ps1 -WhenLoggedOff   # needs an elevated prompt
  powershell -ExecutionPolicy Bypass -File scripts\register-jobs-task.ps1 -Unregister
  powershell -ExecutionPolicy Bypass -File scripts\register-jobs-task.ps1 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [int]$EveryMinutes = 5,
  [switch]$WhenLoggedOff,
  [switch]$Unregister
)

$ErrorActionPreference = "Stop"
$TaskName = "MMR Jobs"
$TaskPath = "\MMR\"
$WebDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$LogDir = Join-Path (Resolve-Path (Join-Path $WebDir "..\..")).Path "backups"

if ($Unregister) {
  if (Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue) {
    if ($PSCmdlet.ShouldProcess($TaskName, "Unregister scheduled task")) {
      Unregister-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Confirm:$false
      Write-Host "Removed $TaskPath$TaskName"
    }
  } else { Write-Host "Not registered: $TaskPath$TaskName" }
  return
}

if (-not (Get-Command npx -ErrorAction SilentlyContinue)) { throw "npx (Node.js) is not on PATH for this user." }
if (-not (Test-Path (Join-Path $WebDir ".env.local"))) { throw "apps\web\.env.local not found." }
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

$cmd = "cd /d `"$WebDir`" && npx tsx --conditions=react-server --env-file=.env.local scripts\jobs.ts > `"$LogDir\jobs-task.log`" 2>&1"
$start = (Get-Date).AddMinutes(1)
$logon = if ($WhenLoggedOff) { "S4U" } else { "Interactive" }
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType $logon -RunLevel Limited
$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c $cmd" -WorkingDirectory $WebDir
$trigger = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
if ($PSCmdlet.ShouldProcess("$TaskPath$TaskName", "Register scheduled task (every $EveryMinutes min): cmd.exe /c $cmd")) {
  Register-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -Action $action -Trigger $trigger -Settings $settings `
    -Principal $principal -Description "Vantique Properties: email outbox every $EveryMinutes min and the daily database backup (scripts/jobs.ts)." -Force | Out-Null
  Write-Host "Registered $TaskPath$TaskName (every $EveryMinutes min, first run $($start.ToString('HH:mm')))"
}
Write-Host "Check:  Get-ScheduledTask -TaskPath '$TaskPath' | Get-ScheduledTaskInfo"
Write-Host "Remove: powershell -ExecutionPolicy Bypass -File scripts\register-jobs-task.ps1 -Unregister"

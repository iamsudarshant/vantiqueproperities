<#
.SYNOPSIS
  Registers (or removes) the two Windows Task Scheduler tasks for Vantique Properties monitoring.

    MMR Monitor Health     every 15 minutes  scripts/monitor-health.ts    (writes data/monitor + monitor_runs)
    MMR Monitor Retry Geo  every hour        scripts/monitor-retry-geo.ts (runs geo:highways / geo:osm-locate when Overpass is up)

  The OWNER runs this once; nothing registers itself. See docs/MONITORING.md.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1
  powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1 -BaseUrl http://localhost:3000
  powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1 -WhenLoggedOff   # needs an elevated prompt
  powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1 -Unregister
  powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1 -WhatIf          # print, change nothing
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$BaseUrl = "http://localhost:3000",
  [int]$HealthMinutes = 15,
  [int]$RetryGeoMinutes = 60,
  [int]$GeoMaxMinutes = 25,
  [switch]$WhenLoggedOff,
  [switch]$Unregister
)

$ErrorActionPreference = "Stop"
$HealthTask = "MMR Monitor Health"
$RetryTask = "MMR Monitor Retry Geo"
$TaskPath = "\MMR\"

# apps/web (this script lives in apps/web/scripts)
$WebDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$MonitorDir = Join-Path (Resolve-Path (Join-Path $WebDir "..\..")).Path "data\monitor"

if ($Unregister) {
  foreach ($name in @($HealthTask, $RetryTask)) {
    if (Get-ScheduledTask -TaskName $name -TaskPath $TaskPath -ErrorAction SilentlyContinue) {
      if ($PSCmdlet.ShouldProcess($name, "Unregister scheduled task")) {
        Unregister-ScheduledTask -TaskName $name -TaskPath $TaskPath -Confirm:$false
        Write-Host "Removed $TaskPath$name"
      }
    } else {
      Write-Host "Not registered: $TaskPath$name"
    }
  }
  return
}

if (-not (Get-Command npx -ErrorAction SilentlyContinue)) { throw "npx (Node.js) is not on PATH for this user." }
if (-not (Test-Path (Join-Path $WebDir ".env.local"))) { throw "apps\web\.env.local not found." }
if ($BaseUrl -notmatch '^https?://[A-Za-z0-9.\-]+(:\d+)?/?$') { throw "BaseUrl must look like http://host:port" }
New-Item -ItemType Directory -Force -Path $MonitorDir | Out-Null

$tsx = "npx tsx --conditions=react-server --env-file=.env.local"
# cmd /c so output redirection works; each log is overwritten per run (reports are kept in data\monitor).
$healthCmd = "cd /d `"$WebDir`" && $tsx scripts\monitor-health.ts --base-url=$BaseUrl --trigger=scheduled > `"$MonitorDir\task-health.log`" 2>&1"
$retryCmd  = "cd /d `"$WebDir`" && $tsx scripts\monitor-retry-geo.ts --max-minutes=$GeoMaxMinutes > `"$MonitorDir\task-retry-geo.log`" 2>&1"

$start = (Get-Date).AddMinutes(2)
$logon = if ($WhenLoggedOff) { "S4U" } else { "Interactive" }
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType $logon -RunLevel Limited

function Register-One([string]$Name, [string]$Cmd, [int]$EveryMinutes, [int]$LimitMinutes, [string]$Description) {
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c $Cmd" -WorkingDirectory $WebDir
  $trigger = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Minutes $EveryMinutes)
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes $LimitMinutes) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  if ($PSCmdlet.ShouldProcess("$TaskPath$Name", "Register scheduled task (every $EveryMinutes min): cmd.exe /c $Cmd")) {
    Register-ScheduledTask -TaskName $Name -TaskPath $TaskPath -Action $action -Trigger $trigger -Settings $settings `
      -Principal $principal -Description $Description -Force | Out-Null
    Write-Host "Registered $TaskPath$Name (every $EveryMinutes min, first run $($start.ToString('HH:mm')))"
  }
}

Register-One $HealthTask $healthCmd $HealthMinutes 10 "Vantique Properties: health checks -> data\monitor and monitor_runs (/admin/health)."
Register-One $RetryTask $retryCmd $RetryGeoMinutes ([Math]::Max(15, 2 * $GeoMaxMinutes + 10)) "Vantique Properties: resume Overpass geo jobs when a mirror is up (lock-protected)."

Write-Host ""
Write-Host "Check:  Get-ScheduledTask -TaskPath '$TaskPath' | Get-ScheduledTaskInfo"
Write-Host "Run now: Start-ScheduledTask -TaskPath '$TaskPath' -TaskName '$HealthTask'"
Write-Host "Remove: powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1 -Unregister"

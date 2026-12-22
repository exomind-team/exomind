[CmdletBinding()]
param(
  [string]$AndroidSdkRoot = $env:ANDROID_SDK_ROOT,
  [string]$DeviceSerial = '',
  [string]$PackageName = 'com.exomind.app',
  [switch]$ClosePicker
)

$ErrorActionPreference = 'Stop'

function Resolve-AdbPath {
  param([string]$SdkRoot)
  if ($SdkRoot) {
    $candidate = Join-Path $SdkRoot 'platform-tools\adb.exe'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  }
  $command = Get-Command adb.exe -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  throw '找不到 adb.exe。请传入 -AndroidSdkRoot 或配置 PATH。'
}

function Invoke-Adb {
  param([string[]]$Arguments)
  & $script:Adb @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "adb 命令失败（退出码 $LASTEXITCODE）：adb $($Arguments -join ' ')"
  }
}

$Adb = Resolve-AdbPath $AndroidSdkRoot
$deviceArgs = @()
if ($DeviceSerial) { $deviceArgs = @('-s', $DeviceSerial) }

$devices = (& $Adb devices) -join "`n"
if ($LASTEXITCODE -ne 0) { throw 'adb devices 执行失败。' }
$connected = $devices -split "`n" | Where-Object { $_ -match "^$([regex]::Escape($DeviceSerial))\s+device$" }
if ($DeviceSerial) {
  if (-not $connected) { throw "设备 $DeviceSerial 未处于 device 状态。`n$devices" }
} elseif (-not ($devices -split "`n" | Where-Object { $_ -match '\sdevice$' })) {
  throw "没有可用的 adb device。`n$devices"
}

Write-Host "ADB: $Adb"
$deviceLabel = if ($DeviceSerial) { $DeviceSerial } else { '默认设备' }
Write-Host "设备: $deviceLabel"
Invoke-Adb ($deviceArgs + @('shell', 'am', 'start', '-W', '-a', 'android.provider.action.PICK_IMAGES', '-t', 'image/*', '--ez', 'android.intent.extra.ALLOW_MULTIPLE', 'true'))

$activity = ((& $Adb @($deviceArgs + @('shell', 'dumpsys', 'activity', 'activities'))) -join "`n")
if ($LASTEXITCODE -ne 0) { throw '读取 dumpsys activity 失败。' }
if ($activity -notmatch 'PhotoPickerActivity') {
  Write-Error '系统未进入 PhotoPickerActivity。以下是当前 Activity 摘要：'
  $activity -split "`n" | Where-Object { $_ -match 'mResumedActivity|mFocusedApp|topResumedActivity' } | Select-Object -First 8 | ForEach-Object { Write-Error $_ }
  exit 1
}

Write-Host 'PASS: android.provider.action.PICK_IMAGES 已进入 PhotoPickerActivity。'
if ($ClosePicker) {
  Invoke-Adb ($deviceArgs + @('shell', 'input', 'keyevent', 'KEYCODE_BACK'))
  Write-Host '已关闭 Photo Picker。'
}

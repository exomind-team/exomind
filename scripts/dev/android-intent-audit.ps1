[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ApkPath,
  [string]$AndroidSdkRoot = $env:ANDROID_SDK_ROOT,
  [string]$DeviceSerial = '',
  [string]$PackageName = 'com.exomind.app'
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

if (-not (Test-Path -LiteralPath $ApkPath -PathType Leaf)) { throw "APK 不存在：$ApkPath" }
$Adb = Resolve-AdbPath $AndroidSdkRoot
$deviceArgs = @()
if ($DeviceSerial) { $deviceArgs = @('-s', $DeviceSerial) }

Write-Host "APK: $((Resolve-Path -LiteralPath $ApkPath).Path)"
Write-Host "ADB: $Adb"
Write-Host '--- APK identity ---'
$apkInfo = & $Adb @($deviceArgs + @('shell', 'pm', 'path', $PackageName))
if ($LASTEXITCODE -ne 0 -or -not $apkInfo) {
  Write-Host "设备上尚未安装 $PackageName，跳过已安装包回读。"
} else {
  & $Adb @($deviceArgs + @('shell', 'dumpsys', 'package', $PackageName)) |
    Select-String -Pattern 'versionName=|versionCode=|lastUpdateTime=|android.provider.action.PICK_IMAGES|android.intent.action.GET_CONTENT|android.intent.action.OPEN_DOCUMENT'
}

Write-Host '--- Photo Picker system smoke ---'
& $Adb @($deviceArgs + @('shell', 'am', 'start', '-W', '-a', 'android.provider.action.PICK_IMAGES', '-t', 'image/*', '--ez', 'android.intent.extra.ALLOW_MULTIPLE', 'true'))
if ($LASTEXITCODE -ne 0) { throw '无法启动 Photo Picker Intent。' }
$activity = ((& $Adb @($deviceArgs + @('shell', 'dumpsys', 'activity', 'activities'))) -join "`n")
if ($activity -notmatch 'PhotoPickerActivity') {
  throw "系统 Photo Picker 未处于前台。请检查设备 API、默认应用和权限。"
}
Write-Host 'PASS: Photo Picker intent and foreground activity are available.'

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^0\.6\.0-beta[1-9][0-9]*$')][string]$Version,
  [string]$SourceRef = '',
  [switch]$Write,
  [string]$LockPath = '.github/beta-build-candidate.json'
)

$ErrorActionPreference = 'Stop'

function Get-GitText {
  param([string[]]$Arguments)
  $value = & git @Arguments
  if ($LASTEXITCODE -ne 0) { throw "git 命令失败：git $($Arguments -join ' ')" }
  return ($value -join "`n").Trim()
}

if (-not (Test-Path -LiteralPath $LockPath -PathType Leaf)) { throw "候选锁不存在：$LockPath" }
$lock = Get-Content -LiteralPath $LockPath -Raw | ConvertFrom-Json
if (-not $SourceRef) { $SourceRef = Get-GitText @('rev-parse', 'HEAD') }
if ($SourceRef -notmatch '^[0-9a-fA-F]{40}$') { throw 'SourceRef 必须是 40 位完整 SHA。' }
$SourceRef = $SourceRef.ToLowerInvariant()

if (-not $Write) {
  if ($lock.expected_version -ne $Version -or $lock.source_ref.ToLowerInvariant() -ne $SourceRef -or $lock.expected_sha.ToLowerInvariant() -ne $SourceRef) {
    throw "候选锁不匹配：expected_version=$($lock.expected_version), source_ref=$($lock.source_ref), expected_sha=$($lock.expected_sha), 目标=$Version/$SourceRef"
  }
  Write-Host "PASS: 候选锁已指向 $Version @ $SourceRef"
  exit 0
}

$payload = [ordered]@{
  expected_version = $Version
  source_ref = $SourceRef
  expected_sha = $SourceRef
}
$json = $payload | ConvertTo-Json -Depth 3
[IO.File]::WriteAllText((Resolve-Path -LiteralPath $LockPath), $json + "`n", [Text.UTF8Encoding]::new($false))
Write-Host "已更新 $LockPath -> $Version @ $SourceRef"
Write-Host '请在提交前运行不带 -Write 的校验模式，并确认 source_ref 与 expected_sha 仍然相同。'

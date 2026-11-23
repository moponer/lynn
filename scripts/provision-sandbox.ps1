# 大 E 沙箱 provisioning（2026-11-23）：建专用沙箱账户 + 批处理登录权 + WFP/防火墙出站拦截。
# 需管理员运行。幂等（已存在则复用）。密码 DPAPI 加密存 .sbx/account.bin（仅本机可解）。
# 用法: pwsh -File scripts/provision-sandbox.ps1 [-DataRoot <dir>]
param([string]$DataRoot = (Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference = 'Stop'
$name = 'LynnSandbox'
$dir = Join-Path $DataRoot '.sbx'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

# 1. 账户（标准用户，随机强密码，非管理员）
$u = Get-LocalUser -Name $name -ErrorAction SilentlyContinue
if (-not $u) {
  $chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*-_=+'.ToCharArray()
  $bytes = [byte[]]::new(28)
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $pwd = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
  $sec = ConvertTo-SecureString $pwd -AsPlainText -Force
  New-LocalUser -Name $name -Password $sec -FullName 'Lynn Sandbox' -Description 'Lynn member command sandbox (no admin)' -PasswordNeverExpires -AccountNeverExpires | Out-Null
  $enc = [System.Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($pwd), $null, 'LocalMachine')
  [IO.File]::WriteAllBytes((Join-Path $dir 'account.bin'), $enc)
  Write-Host "账户已建 + 密码 DPAPI 存储"
} else { Write-Host "账户已存在，复用" }
Add-LocalGroupMember -Group 'Users' -Member $name -ErrorAction SilentlyContinue
$sid = (Get-LocalUser -Name $name).SID.Value
$sid | Out-File (Join-Path $dir 'sid.txt') -Encoding ascii

# 2. 批处理登录权（CreateProcessAsUser / LogonUser BATCH 必需）
$cfg = Join-Path $env:TEMP 'lynn-secpol.cfg'
$db = Join-Path $env:TEMP 'lynn-secpol.sdb'
secedit /export /cfg $cfg /quiet | Out-Null
$line = (Get-Content $cfg | Select-String 'SeBatchLogonRight').Line
if ($line -and $line -notmatch [regex]::Escape($sid)) {
  $new = $line.TrimEnd() + ",*$sid"
  (Get-Content $cfg) -replace [regex]::Escape($line), $new | Set-Content $cfg -Encoding Unicode
  secedit /configure /db $db /cfg $cfg /areas USER_RIGHTS /quiet | Out-Null
  Write-Host "批处理登录权已授"
}
Remove-Item $cfg,$db -ErrorAction SilentlyContinue

# 3. 防火墙出站拦截（按账户 SID，底层 WFP；只拦沙箱，不误伤其他账户）
$ruleName = 'Lynn Sandbox Block Outbound'
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName $ruleName -Direction Outbound -Action Block -LocalUser "D:(A;;CC;;;$sid)" -Profile Any -Enabled True -Description 'Block outbound for Lynn sandbox account (true network isolation)' | Out-Null
  Write-Host "防火墙出站拦截规则已建"
}
# 防火墙 profile 需启用规则才生效（Private 默认可能关）
Get-NetFirewallProfile | Where-Object { -not $_.Enabled } | ForEach-Object {
  Set-NetFirewallProfile -Name $_.Name -Enabled True
  Write-Host "启用防火墙 profile: $($_.Name)"
}
Write-Host "provisioning 完成。沙箱 SID: $sid"

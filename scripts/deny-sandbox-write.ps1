# 给沙箱账户 SID 在指定目录加 deny 写 ACE（SetNamedSecurityInfoW，不递归传播现有子项，新文件继承）。
param([string]$Sid, [string]$Target)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace W -Name Acl -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct TRUSTEE { public IntPtr pMultiple; public uint op; public uint form; public uint type; public IntPtr name; }
[StructLayout(LayoutKind.Sequential)] public struct EA { public uint perm; public uint mode; public uint inherit; public TRUSTEE trustee; }
[DllImport("advapi32.dll", CharSet=CharSet.Unicode)] public static extern uint GetNamedSecurityInfoW(string obj, uint type, uint info, IntPtr owner, IntPtr group, out IntPtr dacl, IntPtr sacl, IntPtr sd);
[DllImport("advapi32.dll", CharSet=CharSet.Unicode)] public static extern uint SetEntriesInAclW(uint count, EA[] entries, IntPtr oldDacl, out IntPtr newDacl);
[DllImport("advapi32.dll", CharSet=CharSet.Unicode)] public static extern uint SetNamedSecurityInfoW(string obj, uint type, uint info, IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);
[DllImport("advapi32.dll", CharSet=CharSet.Unicode)] public static extern bool ConvertStringSidToSidW(string sid, out IntPtr psid);
'@
$psid = [IntPtr]::Zero
if (-not [W.Acl]::ConvertStringSidToSidW($Sid, [ref]$psid)) { throw "SID 转换失败" }
$ea = New-Object W.Acl+EA
$ea.perm = 0x120116  # FILE_GENERIC_WRITE
$ea.mode = 3         # DENY_ACCESS
$ea.inherit = 0x03   # CONTAINER|OBJECT inherit
$ea.trustee = New-Object W.Acl+TRUSTEE
$ea.trustee.form = 0 # TRUSTEE_IS_SID
$ea.trustee.type = 1
$ea.trustee.name = $psid
$oldDacl = [IntPtr]::Zero
$rc = [W.Acl]::GetNamedSecurityInfoW($Target, 1, 4, [IntPtr]::Zero, [IntPtr]::Zero, [ref]$oldDacl, [IntPtr]::Zero, [IntPtr]::Zero)
if ($rc -ne 0) { throw "GetNamedSecurityInfo rc=$rc" }
$newDacl = [IntPtr]::Zero
$rc = [W.Acl]::SetEntriesInAclW(1, @($ea), $oldDacl, [ref]$newDacl)
if ($rc -ne 0) { throw "SetEntriesInAcl rc=$rc" }
$rc = [W.Acl]::SetNamedSecurityInfoW($Target, 1, 4, [IntPtr]::Zero, [IntPtr]::Zero, $newDacl, [IntPtr]::Zero)
if ($rc -ne 0) { throw "SetNamedSecurityInfo rc=$rc" }
Write-Host "deny 写 ACE 已加: $Target (SID $Sid)"

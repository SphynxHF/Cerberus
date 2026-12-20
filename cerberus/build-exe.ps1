# Builds Cerberus-Setup.exe: one small file to share. It embeds Cerberus.zip and unpacks it on the other person's PC.
# Uses the C# compiler that ships with Windows (.NET Framework 4), so nothing needs installing.
#   powershell -File build-exe.ps1
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Out = Join-Path (Split-Path -Parent $Root) "Cerberus-Setup.exe"
$csc = @("$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe", "$env:windir\Microsoft.NET\Framework\v4.0.30319\csc.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw "csc.exe (.NET Framework 4) not found; it ships with Windows." }

& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root "package.ps1")   # fresh Cerberus.zip
$zip = Join-Path (Split-Path -Parent $Root) "Cerberus.zip"
if (Test-Path $Out) { Remove-Item $Out -Force }

$log = & $csc /nologo /target:winexe /optimize+ "/out:$Out" "/resource:$zip,Cerberus.zip" `
    /r:System.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
    (Join-Path $Root "dist\Bootstrap.cs") 2>&1
if (-not (Test-Path $Out)) { throw "Compile failed:`n$($log -join "`n")" }
Write-Host "Built $Out ($([math]::Round((Get-Item $Out).Length / 1KB)) KB)"

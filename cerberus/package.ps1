# Builds Cerberus.zip (the file you share). Run from this folder:  powershell -File package.ps1
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Out = Join-Path (Split-Path -Parent $Root) "Cerberus.zip"
$Stage = Join-Path ([IO.Path]::GetTempPath()) ("lap-" + [guid]::NewGuid().ToString("N"))
$Dir = Join-Path $Stage "Cerberus"
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
foreach ($f in "Setup.bat", "setup-gui.ps1", "setup-worker.ps1", "Install.bat", "Start.bat", "install.ps1", "start.ps1", "lib.ps1", "server.js", "mcp.js", "agents.js", "cloud.js", "extract.js", "README.txt") { Copy-Item (Join-Path $Root $f) $Dir }
Copy-Item (Join-Path $Root "public") $Dir -Recurse
New-Item -ItemType Directory -Force -Path (Join-Path $Dir "workspace\docs") | Out-Null
Set-Content -Path (Join-Path $Dir "workspace\docs\welcome.md") -Encoding UTF8 -Value "# Welcome`n`nThis is a sample document. Turn on 'Docs' in the panel and ask: what is this document about?"
if (Test-Path $Out) { Remove-Item $Out -Force }
Compress-Archive -Path $Dir -DestinationPath $Out
Remove-Item -Recurse -Force $Stage
Write-Host "Built $Out ($([math]::Round((Get-Item $Out).Length / 1KB)) KB)"

# Starts Ollama (if needed) and the panel, then opens the browser. Close this window to stop the panel.
param([int]$Port = 3030)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $Root "lib.ps1")
Update-SessionPath
Set-Location $Root
$Url = "http://localhost:$Port"

$node = Find-Node
$ollama = Find-Ollama
if (-not $node -or -not $ollama) {
    Write-Host "Node.js or Ollama is missing. Run Install.bat first." -ForegroundColor Red
    Read-Host "Press Enter to close"; exit 1
}

if (Test-Url "$Url/") { Write-Host "Panel is already running. Opening it..."; Start-Process $Url; exit 0 }

if (-not (Start-OllamaServer $ollama)) { Write-Host "Couldn't start Ollama. Open the Ollama app from the Start menu and try again." -ForegroundColor Red; Read-Host "Press Enter to close"; exit 1 }

$env:PORT = "$Port"
$env:CERBERUS_SUPERVISED = "1"   # lets the server ask us to restart it after an update (exit code 75)
$opened = $false
do {
    $p = Start-Process -FilePath $node -ArgumentList "server.js" -WorkingDirectory $Root -NoNewWindow -PassThru
    for ($i = 0; $i -lt 20 -and -not (Test-Url "$Url/"); $i++) { Start-Sleep -Milliseconds 400 }
    if ($p.HasExited) { Write-Host "The panel server stopped unexpectedly (is port $Port in use?)." -ForegroundColor Red; Read-Host "Press Enter to close"; exit 1 }
    if (-not $opened) {
        $opened = $true; Start-Process $Url
        Write-Host "`nCerberus is running at $Url" -ForegroundColor Green
        Write-Host "Leave this window open while you use it. Close it (or press Ctrl+C) to stop."
    } else { Write-Host "Cerberus restarted after an update." -ForegroundColor Green }
    $p.WaitForExit()
} while ($p.ExitCode -eq 75)

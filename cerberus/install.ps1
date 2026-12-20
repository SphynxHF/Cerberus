# Cerberus - one-click installer (Windows 10/11).
# Installs Node.js and Ollama if missing, downloads models, creates a desktop shortcut.
#   Install.bat                         normal install
#   install.ps1 -Model qwen3:8b         force a chat model
#   install.ps1 -DryRun                 show what would happen, change nothing
param(
    [string]$Model = "",
    [string]$EmbedModel = "nomic-embed-text",
    [switch]$NoModels,
    [switch]$NoShortcut,
    [switch]$DryRun
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $Root "lib.ps1")

function Write-Step([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Write-Ok([string]$m) { Write-Host "    OK  $m" -ForegroundColor Green }
function Write-Plan([string]$m) { Write-Host "    [dry-run] $m" -ForegroundColor Yellow }
function Stop-Install([string]$m) { Write-Host "`nERROR: $m" -ForegroundColor Red; exit 1 }

Write-Host "Cerberus installer" -ForegroundColor White
if ($DryRun) { Write-Host "(dry run: nothing will be installed or changed)" -ForegroundColor Yellow }

# ---- winget ----
$winget = Find-Tool "winget"
if (-not $winget) { Write-Host "    winget not found (it ships with Windows 11 and current Windows 10 via 'App Installer')." -ForegroundColor Yellow }

function Install-WithWinget([string]$Id, [string]$Label, [string]$ManualUrl) {
    if ($DryRun) { Write-Plan "winget install $Id"; return }
    if (-not $winget) { Stop-Install "$Label is missing and winget isn't available. Install it from $ManualUrl, then run Install.bat again." }
    & $winget install -e --id $Id --accept-package-agreements --accept-source-agreements --silent
    if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) { Stop-Install "winget failed to install $Label (exit $LASTEXITCODE). Install it manually from $ManualUrl and rerun." }
    Update-SessionPath
}

# ---- Node.js ----
Write-Step "Node.js (runs the panel server)"
$node = Find-Node
if ($node -and (Get-NodeMajor $node) -ge 18) { Write-Ok "found $node ($(& $node -v))" }
else {
    Install-WithWinget "OpenJS.NodeJS.LTS" "Node.js" "https://nodejs.org"
    $node = Find-Node
    if (-not $DryRun -and (-not $node -or (Get-NodeMajor $node) -lt 18)) { Stop-Install "Node.js 18+ still not found after install. Open a new window and run Install.bat again." }
    if (-not $DryRun) { Write-Ok "installed ($(& $node -v))" }
}

# ---- Ollama ----
Write-Step "Ollama (runs the AI models locally)"
$ollama = Find-Ollama
if ($ollama) { Write-Ok "found $ollama" }
else {
    Install-WithWinget "Ollama.Ollama" "Ollama" "https://ollama.com/download"
    $ollama = Find-Ollama
    if (-not $DryRun -and -not $ollama) { Stop-Install "Ollama not found after install. Open a new window and run Install.bat again." }
    if (-not $DryRun) { Write-Ok "installed $ollama" }
}

# ---- models ----
$vram = Get-VramMB
if (-not $Model) { $Model = Select-ChatModel $vram }
Write-Step "Models"
Write-Host "    GPU memory detected: $(if ($vram) { "$vram MB" } else { 'none/unknown (using the small, CPU-friendly model)' })"
Write-Host "    Chat model:      $Model"
Write-Host "    Embedding model: $EmbedModel (for document Q&A)"

if ($NoModels) { Write-Host "    Skipping model download (-NoModels)." }
elseif ($DryRun) { Write-Plan "ollama pull $Model"; Write-Plan "ollama pull $EmbedModel" }
else {
    if (-not (Start-OllamaServer $ollama)) { Stop-Install "Ollama didn't start. Launch the Ollama app once from the Start menu, then rerun Install.bat." }
    foreach ($m in @($Model, $EmbedModel)) {
        Write-Host "    Downloading $m (this can take several minutes; it only happens once)..." -ForegroundColor DarkGray
        & $ollama pull $m
        if ($LASTEXITCODE -ne 0) { Stop-Install "Download of '$m' failed. Check your internet connection and rerun Install.bat (it resumes)." }
        Write-Ok $m
    }
}

# ---- config + workspace ----
Write-Step "Configuration"
if ($DryRun) { Write-Plan "write config.json (default model $Model) and create workspace\docs" }
else {
    @{ model = $Model; embedModel = $EmbedModel } | ConvertTo-Json | Set-Content -Path (Join-Path $Root "config.json") -Encoding UTF8
    New-Item -ItemType Directory -Force -Path (Join-Path $Root "workspace\docs") | Out-Null
    Write-Ok "config.json written, workspace ready"
}

# ---- shortcut ----
if (-not $NoShortcut) {
    Write-Step "Desktop shortcut"
    if ($DryRun) { Write-Plan "create 'Cerberus' shortcut on the Desktop" }
    else {
        try {
            $lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Cerberus.lnk"
            $sh = New-Object -ComObject WScript.Shell
            $s = $sh.CreateShortcut($lnk)
            $s.TargetPath = Join-Path $Root "Start.bat"
            $s.WorkingDirectory = $Root
            $s.Description = "Cerberus: private chat, agent and document Q&A"
            $s.Save()
            Write-Ok $lnk
        } catch { Write-Host "    Couldn't create the shortcut ($($_.Exception.Message)). Use Start.bat instead." -ForegroundColor Yellow }
    }
}

Write-Host "`nAll set." -ForegroundColor Green
Write-Host "Start it with the 'Cerberus' desktop shortcut or Start.bat."
if (-not $DryRun -and -not $NoModels) {
    $go = "n"
    try { $go = Read-Host "Launch it now? (Y/n)" } catch { Write-Host "(non-interactive session: not launching)" }
    if ($go -notmatch "^[nN]") { & (Join-Path $Root "start.ps1") }
}

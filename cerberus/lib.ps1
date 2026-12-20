# Shared helpers for install.ps1 / start.ps1 (dot-sourced).

function Update-SessionPath {
    # winget installs change PATH for new shells only; pull the fresh value into this one.
    $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $user = [Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path = "$machine;$user"
}

function Find-Tool {
    param([string]$Name, [string[]]$ExtraPaths = @())
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($p in $ExtraPaths) { if ($p -and (Test-Path $p)) { return $p } }
    return $null
}

function Find-Node {
    Find-Tool "node" @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe")
}

function Find-Ollama {
    Find-Tool "ollama" @("$env:LOCALAPPDATA\Programs\Ollama\ollama.exe", "$env:ProgramFiles\Ollama\ollama.exe")
}

function Get-NodeMajor {
    param([string]$NodePath)
    try { return [int](((& $NodePath -v) -replace "^v", "").Split(".")[0]) } catch { return 0 }
}

function Test-Url {
    param([string]$Url, [int]$TimeoutSec = 2)
    try { Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec | Out-Null; return $true } catch { return $false }
}

function Start-OllamaServer {
    # Makes sure the Ollama API answers on 127.0.0.1:11434. Returns $true when it does.
    param([string]$OllamaExe)
    if (Test-Url "http://127.0.0.1:11434/api/tags") { return $true }
    Write-Host "Starting Ollama..." -ForegroundColor DarkGray
    Start-Process -FilePath $OllamaExe -ArgumentList "serve" -WindowStyle Hidden
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 750
        if (Test-Url "http://127.0.0.1:11434/api/tags") { return $true }
    }
    return $false
}

function Get-VramMB {
    # NVIDIA only (nvidia-smi). Returns 0 when unknown (AMD/Intel/no GPU).
    $smi = Find-Tool "nvidia-smi" @("$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe", "$env:SystemRoot\System32\nvidia-smi.exe")
    if (-not $smi) { return 0 }
    try {
        $vals = & $smi --query-gpu=memory.total --format=csv,noheader,nounits | ForEach-Object { [int]($_.Trim()) }
        return ($vals | Measure-Object -Maximum).Maximum
    } catch { return 0 }
}

function Select-ChatModel {
    param([int]$VramMB)
    if ($VramMB -ge 10000) { return "qwen3:14b" }
    if ($VramMB -ge 6000) { return "qwen3:8b" }
    return "qwen3:4b"   # small GPU, no NVIDIA GPU, or CPU only
}

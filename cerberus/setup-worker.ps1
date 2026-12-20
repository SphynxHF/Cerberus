# Background worker for setup-gui.ps1. Runs in its own runspace and reports to the window through $Q.
# Variables injected by the window: $Root $Q (ConcurrentQueue) $State (synchronized hashtable)
#                                   $ChatModel $EmbedModel $MakeShortcut $DryRun
$ErrorActionPreference = "Stop"
. (Join-Path $Root "lib.ps1")

# Step indexes (must match the list in setup-gui.ps1) and their share of the overall bar.
$W = @(5, 15, 20, 45, 10, 5)
$done = 0.0

function Say([string]$m) { $Q.Enqueue(@{ t = "log"; m = $m }) }
function Mark([int]$i, [string]$s) { $Q.Enqueue(@{ t = "step"; i = $i; s = $s }) }
function Detail([string]$m) { $Q.Enqueue(@{ t = "status"; m = $m }) }
function Frac([int]$i, [double]$f) {   # overall + current-task progress
    $f = [math]::Max(0, [math]::Min(1, $f))
    $Q.Enqueue(@{ t = "prog"; task = [int]($f * 100); all = [int]($done + $W[$i] * $f) })
}
function Finish-Step([int]$i, [string]$s) { Mark $i $s; $script:done += $W[$i]; Frac $i 0; $Q.Enqueue(@{ t = "prog"; task = 0; all = [int]$script:done }) }
function Test-Cancel { if ($State.cancel) { throw "CANCELLED" } }

function Invoke-Streamed([string]$CommandLine, [int]$StepIndex = -1) {
    # Runs a command, streams its output to the log. Lines ended by CR (progress bars) go to the status line.
    if ($DryRun) {   # simulate so the window can be previewed without installing anything
        Say "[dry run] $CommandLine"
        foreach ($pct in 0, 15, 40, 65, 90, 100) {
            Test-Cancel; Detail "[dry run] pulling... $pct%"
            if ($StepIndex -ge 0) { Frac $StepIndex ($pct / 100) }
            Start-Sleep -Milliseconds 350
        }
        return 0
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "cmd.exe"; $psi.Arguments = "/c $CommandLine 2>&1"
    $psi.RedirectStandardOutput = $true; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $p = [System.Diagnostics.Process]::Start($psi); $State.proc = $p.Id
    $sb = New-Object Text.StringBuilder; $held = $null
    $emit = {
        param($text, $isLine)
        $t = ($text -replace "\x1b\[[0-9;?]*[A-Za-z]", "").Trim()
        if (-not $t -or $t -match '^[\-\\|/]$') { return }
        if ($t -match '(\d{1,3})\s?%') { if ($StepIndex -ge 0) { Frac $StepIndex ([double]$Matches[1] / 100) } }
        if ($isLine) { Say $t } else { Detail $t }
    }
    while (($c = $p.StandardOutput.Read()) -ge 0) {
        $ch = [char]$c
        if ($null -ne $held -and $ch -ne "`n") { & $emit $held $false; $held = $null }
        if ($ch -eq "`r") { $held = $sb.ToString(); [void]$sb.Clear() }
        elseif ($ch -eq "`n") { if ($null -ne $held) { & $emit $held $true; $held = $null } else { & $emit $sb.ToString() $true }; [void]$sb.Clear() }
        else { [void]$sb.Append($ch) }
        if ($State.cancel) { break }
    }
    if ($State.cancel) { taskkill /T /F /PID $p.Id 2>&1 | Out-Null; $State.proc = 0; throw "CANCELLED" }
    $p.WaitForExit(); $State.proc = 0
    return $p.ExitCode
}

try {
    # 0 - system check ---------------------------------------------------------
    Mark 0 "run"; Say "Checking this PC..."
    Update-SessionPath
    $vram = Get-VramMB
    Say ("GPU memory: " + $(if ($vram) { "$vram MB" } else { "not detected (a small model will be used if you did not pick one)" }))
    $winget = Find-Tool "winget"
    Say ("winget: " + $(if ($winget) { "available" } else { "NOT found" }))
    Finish-Step 0 "ok"; Test-Cancel

    # 1 - Node.js --------------------------------------------------------------
    Mark 1 "run"; Say "Looking for Node.js 18+..."
    $node = Find-Node
    if ($node -and (Get-NodeMajor $node) -ge 18) { Say "Found Node.js $(& $node -v) at $node"; Finish-Step 1 "skip" }
    else {
        if (-not $winget -and -not $DryRun) { throw "Node.js is missing and winget isn't available. Install Node.js LTS from https://nodejs.org and run Setup again." }
        Say "Installing Node.js LTS with winget (a Windows permission prompt may appear)..."
        $code = Invoke-Streamed "winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements --silent" 1
        if ($code -ne 0 -and $code -ne -1978335189) { throw "winget could not install Node.js (exit $code)." }
        Update-SessionPath
        if (-not $DryRun) { $node = Find-Node; if (-not $node -or (Get-NodeMajor $node) -lt 18) { throw "Node.js was installed but isn't visible yet. Close this window and run Setup again." } }
        Finish-Step 1 "ok"
    }
    Test-Cancel

    # 2 - Ollama ---------------------------------------------------------------
    Mark 2 "run"; Say "Looking for Ollama..."
    $ollama = Find-Ollama
    if ($ollama) { Say "Found Ollama at $ollama"; Finish-Step 2 "skip" }
    else {
        if (-not $winget -and -not $DryRun) { throw "Ollama is missing and winget isn't available. Install it from https://ollama.com/download and run Setup again." }
        Say "Installing Ollama with winget..."
        $code = Invoke-Streamed "winget install -e --id Ollama.Ollama --accept-package-agreements --accept-source-agreements --silent" 2
        if ($code -ne 0 -and $code -ne -1978335189) { throw "winget could not install Ollama (exit $code)." }
        Update-SessionPath; $ollama = Find-Ollama
        if (-not $DryRun -and -not $ollama) { throw "Ollama was installed but isn't visible yet. Close this window and run Setup again." }
        Finish-Step 2 "ok"
    }
    Test-Cancel

    # 3/4 - models ---------------------------------------------------------------
    if (-not $DryRun) {
        Detail "Starting the Ollama engine..."
        if (-not (Start-OllamaServer $ollama)) { throw "The Ollama engine didn't start. Open Ollama from the Start menu once, then run Setup again." }
    }
    $have = @()
    if (-not $DryRun) { $have = @((Invoke-RestMethod "http://127.0.0.1:11434/api/tags" -TimeoutSec 5).models | ForEach-Object { $_.name }) }
    $i = 3
    foreach ($m in @($ChatModel, $EmbedModel)) {
        Mark $i "run"
        if ($have -contains $m -or $have -contains "$m`:latest") { Say "$m is already downloaded."; Finish-Step $i "skip" }
        else {
            Say "Downloading $m. Large models take a while; this only happens once and resumes if interrupted."
            $code = Invoke-Streamed "`"$ollama`" pull $m" $i
            if ($code -ne 0) { throw "Download of '$m' failed (exit $code). Check your internet connection and run Setup again; it resumes where it stopped." }
            Finish-Step $i "ok"
        }
        Test-Cancel; $i++
    }

    # 5 - finish -------------------------------------------------------------------
    Mark 5 "run"; Detail "Writing settings..."
    if ($DryRun) { Say "[dry run] would write config.json, create workspace, add shortcut" }
    else {
        @{ model = $ChatModel; embedModel = $EmbedModel } | ConvertTo-Json | Set-Content -Path (Join-Path $Root "config.json") -Encoding UTF8
        New-Item -ItemType Directory -Force -Path (Join-Path $Root "workspace\docs") | Out-Null
        Say "Settings saved."
        if ($MakeShortcut) {
            try {
                $lnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Cerberus.lnk"
                $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
                $s.TargetPath = Join-Path $Root "Start.bat"; $s.WorkingDirectory = $Root
                $s.Description = "Cerberus: private chat, agent and document Q&A"; $s.Save()
                Say "Desktop shortcut created."
            } catch { Say "Couldn't create the shortcut ($($_.Exception.Message)). Use Start.bat instead." }
        }
    }
    Finish-Step 5 "ok"
    $Q.Enqueue(@{ t = "prog"; task = 100; all = 100 })
    $Q.Enqueue(@{ t = "done"; ok = $true })
}
catch {
    if ($_.Exception.Message -eq "CANCELLED") { Say "Cancelled."; $Q.Enqueue(@{ t = "done"; ok = $false; cancelled = $true }) }
    else { Say "ERROR: $($_.Exception.Message)"; $Q.Enqueue(@{ t = "done"; ok = $false; error = $_.Exception.Message }) }
}

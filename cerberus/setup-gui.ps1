# Cerberus - graphical installer. Double-click Setup.bat (it starts this with a hidden console).
#   -DryRun            simulate the install (nothing is installed or changed)
#   -Screenshot <png>  test helper: run a dry run, save a picture of the window, exit
param([switch]$DryRun, [string]$Screenshot = "")
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $Root "lib.ps1")
if ($Screenshot) { $DryRun = $true }

# ---------- colours / fonts ----------
$cBg = [Drawing.Color]::FromArgb(8, 8, 10); $cPanel = [Drawing.Color]::FromArgb(16, 16, 19); $cPanel2 = [Drawing.Color]::FromArgb(25, 24, 29)
$cText = [Drawing.Color]::FromArgb(236, 231, 231); $cDim = [Drawing.Color]::FromArgb(141, 131, 134); $cAccent = [Drawing.Color]::FromArgb(229, 40, 60)
$cAccent2 = [Drawing.Color]::FromArgb(255, 77, 94); $cLine = [Drawing.Color]::FromArgb(58, 24, 30)
$cGood = [Drawing.Color]::FromArgb(82, 214, 138); $cBad = [Drawing.Color]::FromArgb(255, 138, 76); $cWarn = [Drawing.Color]::FromArgb(245, 184, 75)

# Red progress bar (the stock one is always green/blue).
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.Drawing.Drawing2D; using System.Windows.Forms;
public class RedBar : Control {
    int v;
    public int Value { get { return v; } set { v = Math.Max(0, Math.Min(100, value)); Invalidate(); } }
    public RedBar() { SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint, true); }
    protected override void OnPaint(PaintEventArgs e) {
        Graphics g = e.Graphics; g.Clear(Color.FromArgb(30, 20, 23));
        int w = (int)(Width * v / 100.0);
        if (w > 0) using (LinearGradientBrush br = new LinearGradientBrush(new Rectangle(0, 0, Math.Max(w, 2), Math.Max(Height, 2)), Color.FromArgb(120, 14, 28), Color.FromArgb(255, 77, 94), LinearGradientMode.Horizontal))
            g.FillRectangle(br, 0, 0, w, Height);
    }
}
"@
$fUi = New-Object Drawing.Font("Segoe UI", 9.5); $fBig = New-Object Drawing.Font("Segoe UI Semibold", 19); $fMono = New-Object Drawing.Font("Consolas", 9)

function New-Label($text, $x, $y, $w, $h, $color = $cText, $font = $fUi) {
    $l = New-Object Windows.Forms.Label; $l.Text = $text; $l.Location = "$x,$y"; $l.Size = "$w,$h"; $l.ForeColor = $color; $l.Font = $font; $l.BackColor = [Drawing.Color]::Transparent; $l.UseMnemonic = $false; $l
}

# ---------- window ----------
$form = New-Object Windows.Forms.Form
$form.Text = "Cerberus Setup"; $form.ClientSize = "760,690"; $form.StartPosition = "CenterScreen"
$form.BackColor = $cBg; $form.ForeColor = $cText; $form.Font = $fUi; $form.FormBorderStyle = "FixedSingle"; $form.MaximizeBox = $false

$strip = New-Object RedBar; $strip.Location = "0,0"; $strip.Size = "760,3"; $strip.Value = 100; $form.Controls.Add($strip)
$logo = New-Object Windows.Forms.Panel; $logo.Location = "24,14"; $logo.Size = "44,44"; $logo.BackColor = [Drawing.Color]::Transparent
$logo.Add_Paint({
    param($s, $e)
    $g = $e.Graphics; $g.SmoothingMode = "AntiAlias"; $k = 44 / 32.0
    $pts = @(@(2,26),@(5,8),@(10,15),@(13,6),@(16,15),@(19,6),@(22,15),@(27,8),@(30,26),@(24,22),@(19,26),@(14,22),@(9,26)) | ForEach-Object { New-Object Drawing.PointF([single]($_[0] * $k), [single]($_[1] * $k)) }
    $g.FillPolygon((New-Object Drawing.SolidBrush($cAccent)), [Drawing.PointF[]]$pts)
    foreach ($ex in 9.5, 16, 22.5) { $g.FillEllipse((New-Object Drawing.SolidBrush($cBg)), [single](($ex - 1.4) * $k), [single]((19 - 1.4) * $k), [single](2.8 * $k), [single](2.8 * $k)) }
})
$form.Controls.Add($logo)
$form.Controls.Add((New-Label "CERBERUS" 78 12 500 36 $cText $fBig))
$form.Controls.Add((New-Label "Private chat, agent and document Q&A. Runs on this PC. No cloud." 80 50 600 22 $cDim))

# options
$opt = New-Object Windows.Forms.Panel; $opt.Location = "24,86"; $opt.Size = "712,112"; $opt.BackColor = $cPanel; $form.Controls.Add($opt)
$vram = Get-VramMB
$gpuName = try { (Get-CimInstance Win32_VideoController | Select-Object -First 1).Name } catch { "unknown" }
$rec = Select-ChatModel $vram
$opt.Controls.Add((New-Label "Graphics: $gpuName  ($(if ($vram) { "$vram MB" } else { 'memory unknown' }))" 14 10 680 20 $cDim))
$opt.Controls.Add((New-Label "AI model to download" 14 38 170 22))
$cmb = New-Object Windows.Forms.ComboBox; $cmb.Location = "190,35"; $cmb.Size = "200,26"; $cmb.DropDownStyle = "DropDown"
$cmb.BackColor = $cPanel2; $cmb.ForeColor = $cText; $cmb.FlatStyle = "Flat"
@("qwen3:4b", "qwen3:8b", "qwen3:14b", "llama3.1:8b", "gemma3:4b", "mistral-nemo") | ForEach-Object { [void]$cmb.Items.Add($_) }
$cmb.Text = $rec; $opt.Controls.Add($cmb)
$opt.Controls.Add((New-Label "recommended for this PC: $rec" 400 38 300 22 $cGood))
$chkShortcut = New-Object Windows.Forms.CheckBox; $chkShortcut.Text = "Create a desktop shortcut"; $chkShortcut.Checked = $true; $chkShortcut.Location = "14,72"; $chkShortcut.Size = "230,24"; $chkShortcut.ForeColor = $cText
$chkLaunch = New-Object Windows.Forms.CheckBox; $chkLaunch.Text = "Start the panel when finished"; $chkLaunch.Checked = $true; $chkLaunch.Location = "260,72"; $chkLaunch.Size = "260,24"; $chkLaunch.ForeColor = $cText
$opt.Controls.AddRange(@($chkShortcut, $chkLaunch))

# steps
$steps = @("Check this PC", "Node.js  (runs the panel)", "Ollama  (runs the AI)", "Download chat model", "Download document-search model", "Save settings + shortcut")
$lv = New-Object Windows.Forms.ListView; $lv.Location = "24,210"; $lv.Size = "712,172"; $lv.View = "Details"; $lv.FullRowSelect = $true; $lv.HeaderStyle = "None"
$lv.BackColor = $cPanel; $lv.ForeColor = $cText; $lv.BorderStyle = "None"; $lv.Font = New-Object Drawing.Font("Segoe UI", 10.5); $lv.GridLines = $false
[void]$lv.Columns.Add("", 36); [void]$lv.Columns.Add("", 420); [void]$lv.Columns.Add("", 240)
$null = $lv.Items.Add((New-Object Windows.Forms.ListViewItem))   # row height spacer trick not needed; removed below
$lv.Items.Clear()
foreach ($s in $steps) { $it = New-Object Windows.Forms.ListViewItem("○"); [void]$it.SubItems.Add($s); [void]$it.SubItems.Add("waiting"); $it.ForeColor = $cDim; [void]$lv.Items.Add($it) }
$form.Controls.Add($lv)

# progress
$form.Controls.Add((New-Label "Overall" 24 394 80 20 $cDim))
$pbAll = New-Object RedBar; $pbAll.Location = "24,416"; $pbAll.Size = "712,14"; $form.Controls.Add($pbAll)
$lblTask = New-Label "Ready." 24 438 712 20 $cDim; $form.Controls.Add($lblTask)
$pbTask = New-Object RedBar; $pbTask.Location = "24,460"; $pbTask.Size = "712,6"; $form.Controls.Add($pbTask)

# log
$log = New-Object Windows.Forms.TextBox; $log.Location = "24,482"; $log.Size = "712,140"; $log.Multiline = $true; $log.ReadOnly = $true; $log.ScrollBars = "Vertical"
$log.BackColor = [Drawing.Color]::FromArgb(5, 5, 6); $log.ForeColor = [Drawing.Color]::FromArgb(205, 190, 192); $log.Font = $fMono; $log.BorderStyle = "None"; $form.Controls.Add($log)

# buttons
function New-Button($text, $x, $primary = $false) {
    $b = New-Object Windows.Forms.Button; $b.Text = $text; $b.Location = "$x,636"; $b.Size = "130,36"; $b.FlatStyle = "Flat"; $b.Cursor = "Hand"
    if ($primary) { $b.BackColor = [Drawing.Color]::FromArgb(196, 29, 48); $b.ForeColor = [Drawing.Color]::White; $b.FlatAppearance.BorderColor = $cAccent2; $b.Font = New-Object Drawing.Font("Segoe UI Semibold", 10) }
    else { $b.BackColor = $cPanel2; $b.ForeColor = $cText; $b.FlatAppearance.BorderColor = $cLine }
    $b
}
$btnInstall = New-Button "Install" 606 $true
$btnCancel = New-Button "Close" 466
$btnLaunch = New-Button "Open panel" 326; $btnLaunch.Enabled = $false
$btnFolder = New-Button "Open folder" 24
$form.Controls.AddRange(@($btnInstall, $btnCancel, $btnLaunch, $btnFolder))
$btnFolder.Add_Click({ Start-Process explorer.exe $Root })

# ---------- state ----------
$Q = New-Object 'System.Collections.Concurrent.ConcurrentQueue[object]'
$State = [hashtable]::Synchronized(@{ cancel = $false; proc = 0 })
$script:running = $false; $script:ps = $null; $script:rs = $null; $script:finished = $false

function Append-Log([string]$m) { $log.AppendText("$m`r`n") }
function Set-StepRow([int]$i, [string]$s) {
    $it = $lv.Items[$i]
    switch ($s) {
        "run"  { $it.Text = "▶"; $it.SubItems[2].Text = "working..."; $it.ForeColor = $cAccent2; $lv.EnsureVisible($i) }
        "ok"   { $it.Text = "✔"; $it.SubItems[2].Text = "done"; $it.ForeColor = $cGood }
        "skip" { $it.Text = "✔"; $it.SubItems[2].Text = "already installed"; $it.ForeColor = $cGood }
        "fail" { $it.Text = "✘"; $it.SubItems[2].Text = "failed"; $it.ForeColor = $cBad }
    }
}
$script:currentStep = -1

$timer = New-Object Windows.Forms.Timer; $timer.Interval = 100
$timer.Add_Tick({
    $m = $null
    while ($Q.TryDequeue([ref]$m)) {
        switch ($m.t) {
            "log"    { Append-Log $m.m }
            "status" { $lblTask.Text = $m.m }
            "step"   { if ($m.s -eq "run") { $script:currentStep = $m.i }; Set-StepRow $m.i $m.s }
            "prog"   { $pbTask.Value = [math]::Min(100, $m.task); $pbAll.Value = [math]::Min(100, $m.all) }
            "done"   {
                $script:running = $false; $script:finished = $true; $State.proc = 0
                if ($m.ok) {
                    $lblTask.Text = "All done. Everything is installed."; $lblTask.ForeColor = $cGood; $btnLaunch.Enabled = $true
                    $btnInstall.Text = "Finished"; $btnInstall.Enabled = $false; $btnCancel.Text = "Close"
                    if ($chkLaunch.Checked -and -not $DryRun) { Start-Process (Join-Path $Root "Start.bat") }
                } else {
                    if ($script:currentStep -ge 0 -and -not $m.cancelled) { Set-StepRow $script:currentStep "fail" }
                    $lblTask.ForeColor = $(if ($m.cancelled) { $cWarn } else { $cBad })
                    $lblTask.Text = $(if ($m.cancelled) { "Cancelled. Click Install to continue where it stopped." } else { "Stopped: $($m.error)" })
                    $btnInstall.Text = "Try again"; $btnInstall.Enabled = $true; $btnCancel.Text = "Close"; $cmb.Enabled = $true
                }
            }
        }
    }
})
$timer.Start()

$btnInstall.Add_Click({
    if ($script:running) { return }
    $chat = $cmb.Text.Trim()
    if ($chat -notmatch '^[\w.\-:/]+$') { [void][Windows.Forms.MessageBox]::Show("Please enter a valid model name, for example qwen3:8b.", "Model name"); return }
    $script:running = $true; $State.cancel = $false; $script:currentStep = -1
    $btnInstall.Enabled = $false; $cmb.Enabled = $false; $btnCancel.Text = "Cancel"
    $lblTask.ForeColor = $cDim; $lblTask.Text = "Starting..."; $pbAll.Value = 0; $pbTask.Value = 0
    foreach ($i in 0..($steps.Count - 1)) { $it = $lv.Items[$i]; $it.Text = "○"; $it.SubItems[2].Text = "waiting"; $it.ForeColor = $cDim }
    $rs = [runspacefactory]::CreateRunspace(); $rs.ApartmentState = "STA"; $rs.Open()
    foreach ($kv in @{ Root = $Root; Q = $Q; State = $State; ChatModel = $chat; EmbedModel = "nomic-embed-text"; MakeShortcut = $chkShortcut.Checked; DryRun = [bool]$DryRun }.GetEnumerator()) { $rs.SessionStateProxy.SetVariable($kv.Key, $kv.Value) }
    $ps = [powershell]::Create(); $ps.Runspace = $rs
    [void]$ps.AddScript((Get-Content (Join-Path $Root "setup-worker.ps1") -Raw))
    $script:rs = $rs; $script:ps = $ps
    [void]$ps.BeginInvoke()
})

$btnCancel.Add_Click({
    if ($script:running) {
        if ([Windows.Forms.MessageBox]::Show("Stop the installation? Downloads resume next time.", "Cancel", "YesNo", "Question") -eq "Yes") { $State.cancel = $true; $lblTask.Text = "Cancelling..." }
    } else { $form.Close() }
})
$btnLaunch.Add_Click({ Start-Process (Join-Path $Root "Start.bat") })
$form.Add_FormClosing({
    param($s, $e)
    if ($script:running) {
        if ([Windows.Forms.MessageBox]::Show("Installation is still running. Stop it and close?", "Cancel", "YesNo", "Question") -ne "Yes") { $e.Cancel = $true; return }
        $State.cancel = $true
        if ($State.proc) { try { taskkill /T /F /PID $State.proc 2>&1 | Out-Null } catch {} }
    }
})

if ($Screenshot) {
    # test helper: auto-run a simulated install, snapshot mid-way, snapshot at the end
    $shot = New-Object Windows.Forms.Timer; $shot.Interval = 1000; $script:n = 0
    $shot.Add_Tick({
        $script:n++
        if ($script:n -eq 1) { $btnInstall.PerformClick() }
        if (($script:n -eq 3 -and -not $script:finished) -or ($script:finished -and $script:n -gt 3)) {
            $bmp = New-Object Drawing.Bitmap($form.ClientSize.Width, $form.ClientSize.Height); $form.DrawToBitmap($bmp, (New-Object Drawing.Rectangle(0, 0, $bmp.Width, $bmp.Height)))
            $bmp.Save($(if ($script:finished) { $Screenshot -replace '\.png$', '-done.png' } else { $Screenshot }), [Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
            if ($script:finished) { $form.Close() }
        }
        if ($script:n -gt 90) { $form.Close() }
    })
    $shot.Start()
}

[void]$form.ShowDialog()
$timer.Stop()
if ($script:ps) { try { $script:ps.Stop() } catch {}; try { $script:rs.Close() } catch {} }

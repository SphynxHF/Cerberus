// Cerberus-Setup.exe: unpacks the embedded Cerberus.zip to a permanent folder, then opens Setup (first run) or Cerberus (already set up).
// Silent/automation: CERBERUS_DEST=<folder> skips all prompts; CERBERUS_NOLAUNCH=1 skips opening anything.
// Compiled by build-exe.ps1 with the .NET Framework compiler that ships with Windows (C# 5).
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

static class Program
{
    const string Title = "Cerberus Setup";

    [STAThread]
    static int Main()
    {
        try
        {
            string dest = Environment.GetEnvironmentVariable("CERBERUS_DEST");
            if (String.IsNullOrEmpty(dest))
            {
                dest = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Cerberus");
                if (File.Exists(Path.Combine(dest, "server.js")))
                {
                    DialogResult u = MessageBox.Show("Cerberus is already installed in:\n" + dest + "\n\nUpdate it? Your settings, chats and documents are kept.", Title, MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                    if (u != DialogResult.Yes) return 0;
                }
                else
                {
                    DialogResult r = MessageBox.Show("Cerberus will be installed to:\n" + dest + "\n\nYes = install here\nNo = choose another folder\nCancel = quit", Title, MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question);
                    if (r == DialogResult.Cancel) return 0;
                    if (r == DialogResult.No)
                    {
                        using (FolderBrowserDialog fb = new FolderBrowserDialog())
                        {
                            fb.Description = "Choose where to put the Cerberus folder";
                            if (fb.ShowDialog() != DialogResult.OK) return 0;
                            dest = Path.Combine(fb.SelectedPath, "Cerberus");
                        }
                    }
                }
            }

            Extract(dest);

            if (!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("CERBERUS_NOLAUNCH"))) return 0;
            string next = File.Exists(Path.Combine(dest, "config.json")) ? "Start.bat" : "Setup.bat";
            ProcessStartInfo psi = new ProcessStartInfo(Path.Combine(dest, next));
            psi.WorkingDirectory = dest;
            psi.UseShellExecute = true;
            Process.Start(psi);
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("Couldn't unpack Cerberus:\n\n" + ex.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    static void Extract(string dest)
    {
        string root = Path.GetFullPath(dest).TrimEnd('\\') + "\\";
        Directory.CreateDirectory(root);
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("Cerberus.zip"))
        using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
        {
            foreach (ZipArchiveEntry e in zip.Entries)
            {
                string name = e.FullName.Replace('\\', '/');          // Windows PowerShell zips use backslashes
                if (name.StartsWith("Cerberus/")) name = name.Substring("Cerberus/".Length);
                if (name.Length == 0 || name.EndsWith("/")) continue;  // folders are created as needed
                string target = Path.GetFullPath(Path.Combine(root, name.Replace('/', '\\')));
                if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Bad path in archive: " + e.FullName);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                e.ExtractToFile(target, true);                        // config.json is not in the zip, so settings survive updates
            }
        }
    }
}

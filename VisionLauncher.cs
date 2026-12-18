using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace VisionLauncher
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new LauncherForm());
        }
    }

    public class LauncherForm : Form
    {
        private readonly string _rootDir;
        private readonly int _port = 7777;
        private readonly Label _statusLabel;
        private readonly Label _detailLabel;
        private readonly Button _openBtn;
        private readonly Button _stopBtn;
        private Process _serverProc;
        private bool _startedServerHere;
        private bool _browserOpened;

        public LauncherForm()
        {
            _rootDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            if (!File.Exists(Path.Combine(_rootDir, "server.js")))
            {
                string parent = Directory.GetParent(_rootDir) != null ? Directory.GetParent(_rootDir).FullName : _rootDir;
                if (File.Exists(Path.Combine(parent, "server.js")))
                    _rootDir = parent;
            }

            Text = "VISION";
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            Size = new Size(380, 210);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(0, 0, 0);
            ForeColor = Color.FromArgb(255, 255, 255);

            var title = new Label
            {
                Text = "V I S I O N",
                Font = new Font("Segoe UI", 16, FontStyle.Bold),
                ForeColor = Color.FromArgb(255, 255, 255),
                Location = new Point(22, 18),
                AutoSize = true
            };

            _statusLabel = new Label
            {
                Text = "Initializing systems...",
                Font = new Font("Segoe UI", 10, FontStyle.Regular),
                ForeColor = Color.FromArgb(230, 230, 235),
                Location = new Point(24, 56),
                Size = new Size(320, 24)
            };

            _detailLabel = new Label
            {
                Text = "Engine: Google Gemini  |  Port: " + _port,
                Font = new Font("Segoe UI", 8.5f, FontStyle.Regular),
                ForeColor = Color.FromArgb(145, 145, 160),
                Location = new Point(24, 82),
                Size = new Size(320, 20)
            };

            _openBtn = new Button
            {
                Text = "Open VISION",
                Location = new Point(24, 118),
                Size = new Size(155, 36),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(255, 211, 0),
                ForeColor = Color.Black,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Enabled = false,
                Cursor = Cursors.Hand
            };
            _openBtn.FlatAppearance.BorderSize = 0;
            _openBtn.Click += (s, e) => OpenBrowser();

            _stopBtn = new Button
            {
                Text = "Stop & Exit",
                Location = new Point(191, 118),
                Size = new Size(155, 36),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(34, 34, 42),
                ForeColor = Color.FromArgb(220, 220, 230),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
                Cursor = Cursors.Hand
            };
            _stopBtn.FlatAppearance.BorderColor = Color.FromArgb(60, 60, 72);
            _stopBtn.Click += (s, e) => Close();

            Controls.Add(title);
            Controls.Add(_statusLabel);
            Controls.Add(_detailLabel);
            Controls.Add(_openBtn);
            Controls.Add(_stopBtn);

            Shown += async (s, e) => await StartAllAsync();
            FormClosing += (s, e) => StopServer();
        }

        private void SetStatus(string status, string detail = null)
        {
            if (InvokeRequired) { BeginInvoke(new Action(() => SetStatus(status, detail))); return; }
            _statusLabel.Text = status;
            if (detail != null) _detailLabel.Text = detail;
        }

        private async Task StartAllAsync()
        {
            await Task.Run(() =>
            {
                try
                {
                    if (!File.Exists(Path.Combine(_rootDir, "server.js")))
                    {
                        SetStatus("Error: server.js not found", _rootDir);
                        return;
                    }

                    // 1. Ensure VISION server is running
                    string url = "http://127.0.0.1:" + _port;
                    if (!IsHttpUp(url))
                    {
                        string node = FindExecutable("node.exe", new[] {
                            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"nodejs\node.exe"),
                            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"nodejs\node.exe")
                        });
                        if (node == null)
                        {
                            SetStatus("Node.js not found", "Install Node.js 20+ from https://nodejs.org");
                            return;
                        }

                        SetStatus("Starting VISION server...");
                        _serverProc = Process.Start(new ProcessStartInfo
                        {
                            FileName = node,
                            Arguments = "server.js",
                            WorkingDirectory = _rootDir,
                            UseShellExecute = false,
                            CreateNoWindow = true,
                            WindowStyle = ProcessWindowStyle.Hidden
                        });
                        _startedServerHere = true;

                        for (int i = 0; i < 60 && !IsHttpUp(url); i++)
                        {
                            if (_serverProc != null && _serverProc.HasExited)
                            {
                                SetStatus("Server exited unexpectedly", "Check Node.js / port " + _port);
                                return;
                            }
                            Thread.Sleep(500);
                        }
                    }

                    if (IsHttpUp(url))
                    {
                        SetStatus("VISION is online", "http://localhost:" + _port);
                        BeginInvoke(new Action(() =>
                        {
                            _openBtn.Enabled = true;
                            if (!_browserOpened)
                            {
                                _browserOpened = true;
                                OpenBrowser();
                            }
                        }));
                    }
                    else
                    {
                        SetStatus("Timed out waiting for VISION", "Try running start.bat for logs");
                    }
                }
                catch (Exception ex)
                {
                    SetStatus("Startup error", ex.Message);
                }
            });
        }

        private void OpenBrowser()
        {
            string url = "http://localhost:" + _port;
            string browser = FindFirstExisting(new[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe")
            });

            if (browser != null)
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = browser,
                    Arguments = "--app=" + url + " --window-size=1400,900",
                    UseShellExecute = true
                });
            }
            else
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
            }
        }

        private void StopServer()
        {
            if (_startedServerHere && _serverProc != null)
            {
                try
                {
                    if (!_serverProc.HasExited)
                    {
                        // Kill process tree so child python (Kokoro) processes also exit cleanly
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = "taskkill",
                            Arguments = "/PID " + _serverProc.Id + " /T /F",
                            UseShellExecute = false,
                            CreateNoWindow = true
                        });
                    }
                }
                catch { }
            }
        }

        private static bool IsHttpUp(string url)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = 1500;
                req.Method = "GET";
                using (var resp = (HttpWebResponse)req.GetResponse())
                    return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 500;
            }
            catch
            {
                return false;
            }
        }

        private static string FindExecutable(string name, string[] fallbacks)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                try
                {
                    string candidate = Path.Combine(dir.Trim(), name);
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }
            return FindFirstExisting(fallbacks);
        }

        private static string FindFirstExisting(string[] paths)
        {
            foreach (string p in paths)
            {
                if (!string.IsNullOrEmpty(p) && File.Exists(p)) return p;
            }
            return null;
        }
    }
}

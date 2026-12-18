// Windows versions of what the Mac side does with osascript, open, pmset, pbcopy and friends.
// Everything goes through Windows PowerShell 5.1, which ships with every Windows 10/11 install.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const IS_WIN = process.platform === 'win32';

// A PowerShell single-quoted string literal.
export const psq = s => `'${String(s ?? '').replace(/'/g, "''")}'`;

// PowerShell 5.1 reports errors as CLIXML when its output is piped. Turn that back into text.
function cleanErr(text) {
  text = String(text || '');
  if (!text.startsWith('#< CLIXML')) return text.trim();
  const parts = [...text.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map(m => m[1]);
  return parts.join('')
    .replace(/_x000D_/g, '').replace(/_x000A_/g, '\n')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').filter(l => l.trim() && !/^\s*(At line:|\+|CategoryInfo|FullyQualifiedErrorId)/.test(l)).join('\n').trim();
}

const PRELUDE = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
`;

/** Runs a PowerShell script. Resolves { code, stdout, stderr }, never rejects. */
export function ps(script, { timeout = 30000, cwd } = {}) {
  const encoded = Buffer.from(PRELUDE + script, 'utf16le').toString('base64');
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout, maxBuffer: 8e6, windowsHide: true, cwd }, (err, stdout, stderr) => resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: cleanErr(stderr) || (err ? err.message : ''),
      }));
  });
}

/** A shell command typed by the user or the model: runs as PowerShell. */
export function shell(command, { cwd, timeout = 120000 } = {}) {
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}; ${command}`],
    { cwd, timeout, maxBuffer: 8e6, windowsHide: true }, (err, stdout, stderr) => resolve({
      code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
      stdout: String(stdout || ''),
      stderr: cleanErr(stderr),
    }));
  });
}

const result = (r, message) => r.code === 0 ? { ok: true, message: r.stdout.trim() || message } : { ok: false, error: r.stderr || 'Failed' };

// Mac app names people (and the model) still use, mapped to what Windows calls them.
const WIN_APPS = {
  'system settings': 'Settings', 'system preferences': 'Settings', 'finder': 'File Explorer', 'explorer': 'File Explorer',
  'safari': 'Microsoft Edge', 'edge': 'Microsoft Edge', 'terminal': 'Terminal', 'textedit': 'Notepad', 'notes': 'Notepad',
  'activity monitor': 'Task Manager', 'calculator': 'Calculator', 'music': 'Spotify', 'mail': 'Outlook',
  'anti-gravity': 'Antigravity', 'anti gravity': 'Antigravity', 'antigravity': 'Antigravity',
};
export const winApp = name => WIN_APPS[String(name || '').trim().toLowerCase()] || String(name || '').trim();

/** Opens an app by the name it has in the Start menu (desktop and Store apps alike). */
export async function openApp(name) {
  const n = winApp(name);
  if (n === 'Task Manager') return result(await ps(`Start-Process taskmgr; 'Opened Task Manager'`));
  return result(await ps(`
$n = ${psq(n)}
$q = ($n -replace '[\\s-]+', '').ToLower()
$apps = @(Get-StartApps)
$app = $apps | Where-Object { $_.Name -eq $n } | Select-Object -First 1
if (-not $app) { $app = $apps | Where-Object { $_.Name -like "*$n*" } | Sort-Object { $_.Name.Length } | Select-Object -First 1 }
if (-not $app -and $q) { $app = $apps | Where-Object { ($_.Name -replace '[\\s-]+', '').ToLower() -like "*$q*" } | Sort-Object { $_.Name.Length } | Select-Object -First 1 }
if ($app) { Start-Process ("shell:AppsFolder\\" + $app.AppID); "Opened " + $app.Name; exit 0 }
try { Start-Process $n; "Opened $n" } catch { throw "There's no app called $n on this PC" }
`), `Opened ${n}`);
}

// Processes with a window that match an app name: by process name, window title or description.
// (Reading a protected process's details throws, so errors are ignored while matching.)
const MATCH_PROCS = n => `
$n = ${psq(n)}
$q = ($n -replace '[^a-zA-Z0-9]', '').ToLower()
$ErrorActionPreference = 'SilentlyContinue'
$procs = @(Get-Process | Where-Object {
  $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -notlike '*VISION*' -and (
    $_.ProcessName -like "*$n*" -or $_.MainWindowTitle -like "*$n*" -or $_.Description -like "*$n*" -or
    ($q.Length -ge 4 -and $q.Contains($_.ProcessName.ToLower())))
})
$ErrorActionPreference = 'Stop'
`;

export async function closeApp(name) {
  const n = winApp(name);
  return result(await ps(`${MATCH_PROCS(n)}
if (-not $procs.Count) { throw "$n isn't open" }
foreach ($p in $procs) { [void]$p.CloseMainWindow() }
"Closed $n"`), `Closed ${n}`);
}

export async function forceQuit(name) {
  const n = winApp(name);
  return result(await ps(`${MATCH_PROCS(n)}
$names = @($procs | ForEach-Object { $_.ProcessName } | Sort-Object -Unique)
if (-not $names.Count) { $names = @(Get-Process -Name $n -ErrorAction SilentlyContinue | ForEach-Object { $_.ProcessName } | Sort-Object -Unique) }
if (-not $names.Count) { throw "Couldn't find $n running" }
foreach ($x in $names) { Stop-Process -Name $x -Force }
"Force quit $n"`), `Force quit ${n}`);
}

export async function findFiles(query, kind) {
  const r = await ps(`
$home_ = [Environment]::GetFolderPath('UserProfile')
$items = Get-ChildItem -LiteralPath $home_ -Recurse -Depth 7 -Filter ${psq(`*${query}*`)} ${kind === 'folder' ? '-Directory' : ''} -ErrorAction SilentlyContinue -Force |
  Where-Object { $_.FullName -notmatch '\\\\(AppData|node_modules|\\.[^\\\\]+)(\\\\|$)' } | Select-Object -First 40
$items | ForEach-Object { $_.FullName }`, { timeout: 20000 });
  return r.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}

/** Opens a file, folder or URL with its default app, or with the app named. */
export async function openPath(target, app) {
  if (app) {
    const a = winApp(app);
    if (/^(visual studio code|vs ?code|code)$/i.test(a)) return openVSCode(target);
    return result(await ps(`
$a = ${psq(a)}
$exe = @{ 'google chrome' = 'chrome'; 'chrome' = 'chrome'; 'microsoft edge' = 'msedge'; 'firefox' = 'firefox'; 'brave' = 'brave'; 'notepad' = 'notepad' }[$a.ToLower()]
if (-not $exe) { $exe = $a }
Start-Process -FilePath $exe -ArgumentList ('"' + ${psq(target)} + '"')
"Opened in $a"`), `Opened ${target}`);
  }
  return result(await ps(`Invoke-Item -LiteralPath ${psq(target)}; 'Opened'`), `Opened ${target}`);
}

export async function openUrl(url, browser) {
  if (browser) return openPath(url, browser);
  return result(await ps(`Start-Process ${psq(url)}; 'Opened'`), `Opened ${url}`);
}

export async function openVSCode(target) {
  const arg = target ? ` -ArgumentList ('"' + ${psq(target)} + '"')` : '';
  return result(await ps(`
$code = (Get-Command code.cmd -ErrorAction SilentlyContinue).Source
if (-not $code) { $code = Join-Path $env:LOCALAPPDATA 'Programs\\Microsoft VS Code\\Code.exe' }
if (-not (Test-Path $code)) { throw 'Visual Studio Code is not installed' }
Start-Process -FilePath $code -WindowStyle Hidden${arg}
'Opened VS Code'`), 'Opened VS Code');
}

export async function notify(title, text) {
  return ps(`
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$t = $xml.GetElementsByTagName('text')
[void]$t.Item(0).AppendChild($xml.CreateTextNode(${psq(title)}))
[void]$t.Item(1).AppendChild($xml.CreateTextNode(${psq(text)}))
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))`);
}

export async function darkMode(mode) {
  const m = String(mode || 'toggle').toLowerCase();
  const want = /^(on|dark|true)$/.test(m) ? '0' : /^(off|light|false)$/.test(m) ? '1' : 'toggle';
  const r = await ps(`
$k = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize'
$light = (Get-ItemProperty -Path $k -Name AppsUseLightTheme -ErrorAction SilentlyContinue).AppsUseLightTheme
if ($null -eq $light) { $light = 1 }
$v = ${want === 'toggle' ? '1 - [int]$light' : want}
Set-ItemProperty -Path $k -Name AppsUseLightTheme -Value $v -Type DWord
Set-ItemProperty -Path $k -Name SystemUsesLightTheme -Value $v -Type DWord
if ($v -eq 0) { 'Dark mode is on' } else { 'Dark mode is off' }`);
  return result(r, 'Done');
}

/** Turns the Wi-Fi or Bluetooth radio on or off (no admin rights needed). */
export async function radio(kind, on) {
  const r = await ps(`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $asTask.MakeGenericMethod($type).Invoke($null, @($op)).GetAwaiter().GetResult() }
[Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType = WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioAccessStatus, Windows.System.Devices, ContentType = WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioState, Windows.System.Devices, ContentType = WindowsRuntime] | Out-Null
[void](Await ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]))
$radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
$r = $radios | Where-Object { $_.Kind -eq ${psq(kind)} } | Select-Object -First 1
if (-not $r) { throw 'This PC has no ${kind === 'WiFi' ? 'Wi-Fi' : 'Bluetooth'} radio' }
$s = Await ($r.SetStateAsync(${on ? "'On'" : "'Off'"})) ([Windows.Devices.Radios.RadioAccessStatus])
if ("$s" -ne 'Allowed') { throw "Windows refused ($s)" }
'${kind === 'WiFi' ? 'Wi-Fi' : 'Bluetooth'} ${on ? 'on' : 'off'}'`);
  return result(r, 'Done');
}

export async function sleepSystem() {
  return result(await ps(`Add-Type -AssemblyName System.Windows.Forms
[void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)
'Sleeping'`), 'Sleeping');
}

export async function emptyTrash() {
  return result(await ps(`Clear-RecycleBin -Force -ErrorAction SilentlyContinue; 'Recycle Bin emptied'`), 'Recycle Bin emptied');
}

export async function lockScreen() {
  return result(await ps(`rundll32.exe user32.dll,LockWorkStation; 'Screen locked'`), 'Screen locked');
}

/** True while the lock screen (LogonUI) is up. */
export async function screenLocked() {
  const r = await ps(`if (Get-Process LogonUI -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`);
  return r.stdout.trim() === 'yes';
}

/** { percent, charging } for laptops, null on desktops. */
export async function battery() {
  const r = await ps(`
$b = Get-CimInstance Win32_Battery | Select-Object -First 1
if ($b) { '{0};{1};{2}' -f $b.EstimatedChargeRemaining, $b.BatteryStatus, $b.EstimatedRunTime }`, { timeout: 15000 });
  const [pct, status, mins] = r.stdout.trim().split(';').map(Number);
  if (!Number.isFinite(pct)) return null;
  // BatteryStatus 2 = on AC power; 6-9 = charging.
  const plugged = status === 2 || (status >= 6 && status <= 9);
  return { percent: pct, charging: plugged && pct < 100, plugged, minutesLeft: !plugged && mins > 0 && mins < 71582 ? mins : null };
}

export async function setClipboard(text) {
  const tmp = path.join(os.tmpdir(), `vision-clip-${Date.now()}.txt`);
  await fsp.writeFile(tmp, text, 'utf8');
  const r = await ps(`Get-Content -LiteralPath ${psq(tmp)} -Raw -Encoding UTF8 | Set-Clipboard`);
  fs.rm(tmp, { force: true }, () => {});
  return r.code === 0;
}

export async function getClipboard() {
  return (await ps(`Get-Clipboard -Raw`)).stdout.replace(/\r\n/g, '\n').trim();
}

export async function zip(folder, dest) {
  const r = await ps(`Compress-Archive -LiteralPath ${psq(folder)} -DestinationPath ${psq(dest)} -Force`, { timeout: 300000 });
  return { code: r.code, stderr: r.stderr };
}

// Mac-style shortcuts (the model and the UI both think in cmd+...) to what Windows uses.
const COMBOS = {
  'ctrl+cmd+f': 'f11', 'cmd+ctrl+f': 'f11', 'cmd+[': 'alt+left', 'cmd+]': 'alt+right',
  'cmd+up': 'ctrl+home', 'cmd+down': 'ctrl+end', 'cmd+left': 'home', 'cmd+right': 'end',
  'cmd+shift+z': 'ctrl+y', 'cmd+space': 'win+s', 'cmd+q': 'alt+f4', 'cmd+h': 'win+down',
  'cmd+m': 'win+down', 'cmd+backspace': 'shift+delete', 'cmd+,': 'ctrl+,', 'ctrl+cmd+q': 'win+l',
};
export function winCombo(combo) {
  const c = String(combo || '').toLowerCase().replace(/\s+/g, '').replace(/command|⌘/g, 'cmd').replace(/option|opt|⌥/g, 'alt');
  return COMBOS[c] || c.replace(/\bcmd\b/g, 'ctrl');
}

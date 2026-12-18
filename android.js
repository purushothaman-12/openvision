// Android phone control via ADB (USB or Wireless Debugging / Wi-Fi / Tailscale).
// Auto-discovers adb.exe on Windows/macOS and exposes device, input, app, and screen capture helpers.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';

const ADB_CANDIDATES = IS_WIN
  ? [
      path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
      path.join(os.homedir(), 'platform-tools', 'adb.exe'),
      'C:\\platform-tools\\adb.exe',
      'D:\\platform-tools\\adb.exe',
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Android', 'platform-tools', 'adb.exe'),
    ]
  : [
      '/opt/homebrew/bin/adb',
      '/usr/local/bin/adb',
      path.join(os.homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
    ];

export function findAdb() {
  const pathEnv = process.env.PATH || '';
  const bin = IS_WIN ? 'adb.exe' : 'adb';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir.trim(), bin);
    try { if (fs.existsSync(candidate)) return candidate; } catch {}
  }
  for (const c of ADB_CANDIDATES) {
    try { if (c && fs.existsSync(c)) return c; } catch {}
  }
  return null;
}

export function execAdb(args, { timeout = 15000, encoding = 'utf8' } = {}) {
  const adb = findAdb();
  if (!adb) return Promise.resolve({ code: 1, stdout: '', stderr: 'ADB (Android Debug Bridge) is not installed' });
  return new Promise(resolve => {
    execFile(adb, args, { timeout, maxBuffer: 16e6, windowsHide: true, encoding }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout || '',
        stderr: String(stderr || (err ? err.message : '')),
      });
    });
  });
}

let preferredSerial = '';

export async function listDevices() {
  const adb = findAdb();
  if (!adb) return { adbFound: false, adbPath: null, devices: [] };
  const r = await execAdb(['devices', '-l'], { timeout: 8000 });
  const devices = [];
  for (const line of String(r.stdout).split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+(device|offline|unauthorized)\b(.*)$/);
    if (!m) continue;
    const [, serial, state, rest] = m;
    const model = (rest.match(/model:(\S+)/) || [])[1]?.replace(/_/g, ' ') || '';
    devices.push({ serial, state, model });
  }
  return { adbFound: true, adbPath: adb, devices };
}

async function targetSerial() {
  const { adbFound, devices } = await listDevices();
  if (!adbFound) return { ok: false, error: 'ADB is not installed. Install Android Platform-Tools (`winget install Google.PlatformTools`).' };
  const ready = devices.filter(d => d.state === 'device');
  if (!ready.length) {
    const unauth = devices.find(d => d.state === 'unauthorized');
    if (unauth) return { ok: false, error: `Phone ${unauth.serial} needs USB debugging permission — tap "Allow" on your Android screen.` };
    return { ok: false, error: 'No Android phone connected. Plug in via USB (with USB Debugging on) or connect via Wi-Fi in the Android section.' };
  }
  if (preferredSerial && ready.some(d => d.serial === preferredSerial)) return { ok: true, serial: preferredSerial };
  preferredSerial = ready[0].serial;
  return { ok: true, serial: preferredSerial };
}

async function adbDevice(args, opts) {
  const t = await targetSerial();
  if (!t.ok) return { ok: false, error: t.error };
  const r = await execAdb(['-s', t.serial, ...args], opts);
  if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout || 'ADB command failed').trim() };
  return { ok: true, serial: t.serial, stdout: typeof r.stdout === 'string' ? r.stdout.trim() : r.stdout };
}

export async function pairAndConnect({ address, code }) {
  const addr = String(address || '').trim();
  if (!addr) return { ok: false, error: 'Enter phone IP:port (e.g. 192.168.1.50:5555)' };
  const target = addr.includes(':') ? addr : `${addr}:5555`;

  if (code) {
    const p = await execAdb(['pair', target, String(code).trim()], { timeout: 15000 });
    if (p.code !== 0 && !/Successfully paired/i.test(p.stdout)) {
      return { ok: false, error: (p.stderr || p.stdout || 'Pairing failed').trim() };
    }
    return { ok: true, message: `Paired with ${target}. Now enter the main Wireless Debugging IP:port (without pairing code) and click Connect.` };
  }

  const c = await execAdb(['connect', target], { timeout: 12000 });
  const out = `${c.stdout}\n${c.stderr}`.trim();
  if (c.code !== 0 || /unable to connect|failed to connect|cannot connect/i.test(out)) {
    return { ok: false, error: out || `Could not connect to ${target}` };
  }
  preferredSerial = target;
  return { ok: true, message: out || `Connected to ${target}` };
}

export async function enableWifiAdb() {
  const t = await targetSerial();
  if (!t.ok) return t;
  const ipRes = await execAdb(['-s', t.serial, 'shell', 'ip', 'route']);
  const ipMatch = String(ipRes.stdout).match(/src\s+(\d+\.\d+\.\d+\.\d+)/);
  const r = await execAdb(['-s', t.serial, 'tcpip', '5555']);
  if (r.code !== 0) return { ok: false, error: (r.stderr || r.stdout).trim() };
  const ip = ipMatch ? `${ipMatch[1]}:5555` : 'your phone IP:5555';
  return { ok: true, ip: ipMatch ? ipMatch[1] : '', message: `Wireless ADB enabled on ${ip}. You can unplug USB and connect to ${ip}.` };
}

export async function disconnectPhone(address) {
  const args = address ? ['disconnect', String(address).trim()] : ['disconnect'];
  const r = await execAdb(args);
  preferredSerial = '';
  return { ok: r.code === 0, message: (r.stdout || 'Disconnected').trim() };
}

export async function status() {
  const { adbFound, adbPath, devices } = await listDevices();
  if (!adbFound) return { ok: false, adbFound: false, devices: [], error: 'ADB not installed' };
  const ready = devices.find(d => d.state === 'device');
  if (!ready) return { ok: true, adbFound: true, adbPath, connected: false, devices };
  const [ver, batt, size] = await Promise.all([
    execAdb(['-s', ready.serial, 'shell', 'getprop', 'ro.build.version.release']),
    execAdb(['-s', ready.serial, 'shell', 'dumpsys', 'battery']),
    execAdb(['-s', ready.serial, 'shell', 'wm', 'size']),
  ]);
  const level = (String(batt.stdout).match(/level:\s*(\d+)/) || [])[1];
  const screen = (String(size.stdout).match(/(\d+x\d+)/) || [])[1];
  return {
    ok: true,
    adbFound: true,
    adbPath,
    connected: true,
    serial: ready.serial,
    model: ready.model || ready.serial,
    android: String(ver.stdout).trim(),
    battery: level ? `${level}%` : '',
    screen: screen || '',
    devices,
  };
}

export async function tap(x, y) {
  const nx = Math.round(Number(x)), ny = Math.round(Number(y));
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return { ok: false, error: 'Give x and y coordinates to tap' };
  const r = await adbDevice(['shell', 'input', 'tap', String(nx), String(ny)]);
  return r.ok ? { ok: true, message: `Tapped (${nx}, ${ny}) on phone` } : r;
}

export async function swipe({ direction, from_x, from_y, to_x, to_y, duration = 300 }) {
  if ([from_x, from_y, to_x, to_y].every(v => Number.isFinite(Number(v)) && v !== '')) {
    const args = ['shell', 'input', 'swipe', String(Math.round(from_x)), String(Math.round(from_y)), String(Math.round(to_x)), String(Math.round(to_y)), String(Math.round(duration))];
    const r = await adbDevice(args);
    return r.ok ? { ok: true, message: 'Swiped on phone' } : r;
  }
  const sz = await adbDevice(['shell', 'wm', 'size']);
  const m = sz.ok && String(sz.stdout).match(/(\d+)x(\d+)/);
  const w = m ? Number(m[1]) : 1080, h = m ? Number(m[2]) : 2400;
  const cx = Math.round(w / 2), cy = Math.round(h / 2);
  const d = String(direction || 'up').toLowerCase();
  const map = {
    up: [cx, Math.round(h * 0.72), cx, Math.round(h * 0.28)],
    down: [cx, Math.round(h * 0.28), cx, Math.round(h * 0.72)],
    left: [Math.round(w * 0.8), cy, Math.round(w * 0.2), cy],
    right: [Math.round(w * 0.2), cy, Math.round(w * 0.8), cy],
  };
  const pts = map[d] || map.up;
  const r = await adbDevice(['shell', 'input', 'swipe', ...pts.map(String), String(Math.round(duration))]);
  return r.ok ? { ok: true, message: `Swiped ${d} on phone` } : r;
}

export async function typeText(text, enter = false) {
  const s = String(text ?? '');
  if (!s) return { ok: false, error: 'Nothing to type' };
  // ADB input text treats %s as space and requires escaping shell/input metacharacters
  const escaped = s
    .replace(/\\/g, '\\\\')
    .replace(/(["'`$&|;<>()~*?[\]{}])/g, '\\$1')
    .replace(/ /g, '%s');
  const r = await adbDevice(['shell', 'input', 'text', escaped]);
  if (!r.ok) return r;
  if (enter) await adbDevice(['shell', 'input', 'keyevent', '66']);
  return { ok: true, message: `Typed on phone${enter ? ' and pressed Enter' : ''}` };
}

const KEY_MAP = {
  home: 3,
  back: 4,
  call: 5,
  endcall: 6,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  volup: 24,
  volumeup: 24,
  voldown: 25,
  volumedown: 25,
  power: 26,
  camera: 27,
  enter: 66,
  return: 66,
  backspace: 67,
  delete: 67,
  notifications: 83,
  playpause: 85,
  next: 87,
  previous: 88,
  mute: 164,
  recents: 187,
  apps: 187,
  sleep: 223,
  wakeup: 224,
  wake: 224,
};

export async function key(name) {
  const k = String(name || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
  const code = KEY_MAP[k] || (/^\d+$/.test(k) ? Number(k) : null);
  const arg = code ? String(code) : `KEYCODE_${String(name).toUpperCase()}`;
  const r = await adbDevice(['shell', 'input', 'keyevent', arg]);
  return r.ok ? { ok: true, message: `Pressed ${name} on phone` } : r;
}

const APP_PACKAGES = {
  whatsapp: 'com.whatsapp',
  youtube: 'com.google.android.youtube',
  chrome: 'com.android.chrome',
  spotify: 'com.spotify.music',
  instagram: 'com.instagram.android',
  settings: 'com.android.settings',
  camera: 'com.android.camera',
  phone: 'com.google.android.dialer',
  dialer: 'com.google.android.dialer',
  messages: 'com.google.android.apps.messaging',
  maps: 'com.google.android.apps.maps',
  gmail: 'com.google.android.gm',
  clock: 'com.google.android.deskclock',
  calculator: 'com.google.android.calculator',
  playstore: 'com.android.vending',
  telegram: 'org.telegram.messenger',
  discord: 'com.discord',
  x: 'com.twitter.android',
  twitter: 'com.twitter.android',
};

export async function openApp(name) {
  const q = String(name || '').trim().toLowerCase();
  if (!q) return { ok: false, error: 'Give an app name' };
  let pkg = APP_PACKAGES[q.replace(/\s+/g, '')] || (q.includes('.') ? q : null);
  if (!pkg) {
    const list = await adbDevice(['shell', 'pm', 'list', 'packages']);
    if (!list.ok) return list;
    const match = String(list.stdout).split(/\r?\n/)
      .map(l => l.replace(/^package:/, '').trim())
      .find(p => p.toLowerCase().includes(q.replace(/\s+/g, '')));
    pkg = match;
  }
  if (!pkg) return { ok: false, error: `Could not find "${name}" installed on phone` };
  const r = await adbDevice(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
  return r.ok ? { ok: true, message: `Opened ${pkg} on phone` } : r;
}

export async function openUrl(url) {
  const u = String(url || '').trim();
  if (!u) return { ok: false, error: 'Give a URL' };
  const r = await adbDevice(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', u]);
  return r.ok ? { ok: true, message: `Opened ${u} on phone` } : r;
}

export async function screenshotBase64() {
  const t = await targetSerial();
  if (!t.ok) return t;
  const r = await execAdb(['-s', t.serial, 'exec-out', 'screencap', '-p'], { timeout: 12000, encoding: 'buffer' });
  if (r.code !== 0 || !r.stdout?.length) return { ok: false, error: 'Phone screenshot failed' };
  return { ok: true, serial: t.serial, image: Buffer.from(r.stdout).toString('base64') };
}

export async function shell(command) {
  const cmd = String(command || '').trim();
  if (!cmd) return { ok: false, error: 'No command given' };
  const r = await adbDevice(['shell', cmd], { timeout: 20000 });
  return r.ok ? { ok: true, message: r.stdout || 'Done', output: r.stdout } : r;
}

// Clipboard sync between the PC and connected phones. Off by default every
// time the program starts (same safety posture as remote control) since
// clipboard content can be sensitive (passwords, OTP codes, etc).
//
// Direction PC -> phone: we poll the OS clipboard every ~1.5s (no native
// addons needed - just shell out to the platform's own clipboard tool) and
// broadcast changes over the WebSocket; the phone app writes them into its
// own clipboard via the Native bridge.
//
// Direction phone -> PC: the phone sends {type:'clipboard', text} when its
// own clipboard changes; we write that straight into the PC's OS clipboard.
//
// `lastText` is shared between both directions so a value that we just
// wrote out (in either direction) doesn't get echoed back and bounce.

const { spawn, execFile } = require('child_process');

let enabled = false;
let lastText = '';
let pollTimer = null;
let broadcastFn = null;
const listeners = [];

function init(broadcast) {
  broadcastFn = broadcast;
}

function onStateChange(cb) {
  listeners.push(cb);
}

function emitState() {
  for (const cb of listeners) {
    try { cb(); } catch { /* ignore listener errors */ }
  }
}

function readClipboard(cb) {
  try {
    if (process.platform === 'win32') {
      execFile('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '[Console]::Out.Write((Get-Clipboard -Raw -ErrorAction SilentlyContinue))'],
        { windowsHide: true, timeout: 3000 },
        (err, stdout) => cb(err ? null : stdout));
    } else if (process.platform === 'darwin') {
      execFile('pbpaste', [], { timeout: 3000 }, (err, stdout) => cb(err ? null : stdout));
    } else {
      execFile('xclip', ['-selection', 'clipboard', '-o'], { timeout: 3000 }, (err, stdout) => {
        if (!err) return cb(stdout);
        execFile('xsel', ['--clipboard', '--output'], { timeout: 3000 }, (err2, stdout2) => cb(err2 ? null : stdout2));
      });
    }
  } catch {
    cb(null);
  }
}

function writeClipboard(text) {
  try {
    let p;
    if (process.platform === 'win32') {
      // Pipe the text in via stdin (instead of a CLI argument) so odd
      // characters in the clipboard can never be interpreted as extra
      // PowerShell arguments/commands.
      p = spawn('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '$t = [Console]::In.ReadToEnd(); Set-Clipboard -Value $t'],
        { windowsHide: true });
    } else if (process.platform === 'darwin') {
      p = spawn('pbcopy', []);
    } else {
      p = spawn('xclip', ['-selection', 'clipboard']);
      p.on('error', () => {
        try {
          const p2 = spawn('xsel', ['--clipboard', '--input']);
          p2.stdin.write(text);
          p2.stdin.end();
          p2.on('error', () => {});
        } catch { /* no clipboard tool available on this Linux system */ }
      });
    }
    p.stdin.write(text);
    p.stdin.end();
    p.on('error', () => {}); // swallow ENOENT etc. - clipboard tool missing
  } catch { /* best-effort only */ }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (!enabled) return;
    readClipboard((text) => {
      if (text == null) return;
      text = text.replace(/\r\n/g, '\n');
      if (text.length > 20000) return; // ignore huge blobs (e.g. copied images as data)
      if (text === lastText) return;
      lastText = text;
      if (broadcastFn) broadcastFn(text);
    });
  }, 1500);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

function handle(d) {
  if (d.type === 'clipboard_toggle') {
    enabled = !!d.enabled;
    if (enabled) startPolling(); else stopPolling();
    emitState();
    return;
  }
  if (d.type === 'clipboard') {
    if (!enabled) return;
    const text = String(d.text || '').slice(0, 20000);
    if (!text || text === lastText) return;
    lastText = text;
    writeClipboard(text);
    // Also forward to any other connected devices (e.g. a second phone) -
    // harmless to echo back to the sender too, since its own "already sent
    // this value" guard will just ignore it.
    if (broadcastFn) broadcastFn(text);
  }
}

function state() {
  return { enabled };
}

module.exports = { init, handle, state, onStateChange, stopPolling };

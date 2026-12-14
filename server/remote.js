'use strict';
/*
 * Remote control: lets the phone drive the PC's mouse, keyboard and a
 * keyboard-mapped virtual gamepad. Windows only (uses Win32 SendInput via a
 * small persistent PowerShell helper process - no extra drivers needed).
 *
 * Turned OFF by default every time the PC program starts; whoever is at
 * either device must switch it on from the chat before it works, and it
 * never persists across restarts.
 */
const { spawn } = require('child_process');

const SUPPORTED = process.platform === 'win32';

// Windows Virtual-Key codes the UI can ask for by name.
const VK = {
  Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18,
  Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
  Meta: 91,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119,
  F9: 120, F10: 121, F11: 122, F12: 123,
  VolumeMute: 173, VolumeDown: 174, VolumeUp: 175,
  MediaNext: 176, MediaPrev: 177, MediaStop: 178, MediaPlayPause: 179,
};
for (let i = 0; i < 26; i++) VK[String.fromCharCode(65 + i)] = 65 + i; // A-Z
for (let i = 0; i <= 9; i++) VK['Digit' + i] = 48 + i; // Digit0-Digit9

// The PowerShell-side helper: one small C# type (SendInput P/Invoke) plus a
// stdin command loop. One JSON object per line; nothing is printed back
// except on startup, so a hung pipe cannot stall the server.
const PS_BOOTSTRAP = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PhoneChatInput {
  [StructLayout(LayoutKind.Sequential)]
  struct INPUT { public int type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)]
  struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  const uint MOVE=0x0001, LDOWN=0x0002, LUP=0x0004, RDOWN=0x0008, RUP=0x0010, MDOWN=0x0020, MUP=0x0040, WHEEL=0x0800;
  const uint KEYUP=0x0002, UNICODE=0x0004;
  static void Send(INPUT i){ var a = new INPUT[]{i}; SendInput(1, a, Marshal.SizeOf(typeof(INPUT))); }
  public static void MoveRelative(int dx, int dy){
    var i = new INPUT(); i.type = 0; i.U.mi = new MOUSEINPUT{ dx=dx, dy=dy, dwFlags=MOVE }; Send(i);
  }
  public static void MouseButton(string button, bool down){
    uint f = 0;
    if (button=="left") f = down?LDOWN:LUP;
    else if (button=="right") f = down?RDOWN:RUP;
    else if (button=="middle") f = down?MDOWN:MUP;
    else return;
    var i = new INPUT(); i.type = 0; i.U.mi = new MOUSEINPUT{ dwFlags=f }; Send(i);
  }
  public static void Wheel(int delta){
    var i = new INPUT(); i.type = 0; i.U.mi = new MOUSEINPUT{ mouseData=(uint)delta, dwFlags=WHEEL }; Send(i);
  }
  public static void Key(ushort vk, bool down){
    var i = new INPUT(); i.type = 1; i.U.ki = new KEYBDINPUT{ wVk=vk, dwFlags = down?0u:KEYUP }; Send(i);
  }
  public static void TypeChar(char c){
    var i1 = new INPUT(); i1.type = 1; i1.U.ki = new KEYBDINPUT{ wScan=(ushort)c, dwFlags=UNICODE };
    var i2 = new INPUT(); i2.type = 1; i2.U.ki = new KEYBDINPUT{ wScan=(ushort)c, dwFlags=UNICODE|KEYUP };
    var a = new INPUT[]{ i1, i2 }; SendInput(2, a, Marshal.SizeOf(typeof(INPUT)));
  }
}
"@
Write-Output 'PHONECHAT_REMOTE_READY'
while ($line = [Console]::In.ReadLine()) {
  try {
    $cmd = $line | ConvertFrom-Json
    switch ($cmd.t) {
      'move' { [PhoneChatInput]::MoveRelative([int]$cmd.x, [int]$cmd.y) }
      'btn'  { [PhoneChatInput]::MouseButton([string]$cmd.b, [bool]$cmd.d) }
      'wheel'{ [PhoneChatInput]::Wheel([int]$cmd.y) }
      'key'  { [PhoneChatInput]::Key([uint16]$cmd.k, [bool]$cmd.d) }
      'text' { foreach ($ch in [string]$cmd.s.ToCharArray()) { [PhoneChatInput]::TypeChar($ch) } }
    }
  } catch {}
}
`;

let proc = null;
let ready = false;
let enabled = false;
let onStateChange = () => {};

function spawnBridge() {
  if (!SUPPORTED || proc) return;
  try {
    proc = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  } catch {
    proc = null;
    return;
  }
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    if (chunk.includes('PHONECHAT_REMOTE_READY')) { ready = true; onStateChange(); }
  });
  proc.on('exit', () => { proc = null; ready = false; onStateChange(); });
  proc.on('error', () => { proc = null; ready = false; onStateChange(); });
  proc.stdin.write(PS_BOOTSTRAP + '\n');
}

function stopBridge() {
  if (proc) { try { proc.stdin.end(); proc.kill(); } catch { /* already gone */ } }
  proc = null;
  ready = false;
}

function clamp(n, lo, hi) { n = Number(n) || 0; return Math.max(lo, Math.min(hi, n)); }

function send(obj) {
  if (!proc || !ready) return;
  try { proc.stdin.write(JSON.stringify(obj) + '\n'); } catch { /* bridge died mid-write */ }
}

// Called for every `{type:'remote_*'}` websocket message, already known to
// come from an authenticated device.
function handle(d) {
  if (d.type === 'remote_toggle') {
    enabled = !!d.enabled && SUPPORTED;
    if (enabled) spawnBridge(); else stopBridge();
    onStateChange();
    return;
  }
  if (!enabled || !SUPPORTED) return;
  switch (d.type) {
    case 'remote_move':
      send({ t: 'move', x: Math.round(clamp(d.dx, -400, 400)), y: Math.round(clamp(d.dy, -400, 400)) });
      break;
    case 'remote_button':
      if (['left', 'right', 'middle'].includes(d.button)) send({ t: 'btn', b: d.button, d: !!d.down });
      break;
    case 'remote_wheel':
      send({ t: 'wheel', y: Math.round(clamp(d.dy, -2000, 2000)) });
      break;
    case 'remote_key':
      if (VK[d.key] !== undefined) send({ t: 'key', k: VK[d.key], d: !!d.down });
      break;
    case 'remote_text':
      send({ t: 'text', s: String(d.text || '').slice(0, 2000) });
      break;
  }
}

function state() {
  return { supported: SUPPORTED, enabled, ready: SUPPORTED ? ready : false, platform: process.platform };
}

module.exports = {
  handle,
  state,
  stopBridge,
  onStateChange: (fn) => { onStateChange = fn; },
};

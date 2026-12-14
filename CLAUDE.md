# PhoneChat — PC side

Context for whoever (human or Claude) picks up this repo next. This project was
built almost entirely through an AI coding assistant across many iterative
rounds in a chat environment with no real Windows/macOS/Linux machine and no
Android device/emulator available — so a lot of this code is "should be
correct and has been reasoned through carefully" rather than "tested on real
hardware." That is the single most important thing to know before changing
anything here. See **Testing status** below.

## What this is

PhoneChat is a chat-style app that connects a phone and a PC **over the local
Wi-Fi network only** (no internet, no cloud relay) so the user can send text,
photos, videos, voice notes and files back and forth, and (as of the latest
rounds) sync the clipboard and get background notifications. The companion
Android app lives in the sibling repo **`adham206/phonechat-android`** — the
two repos together are "the project." There is currently no iOS app.

The product owner (the person who has been directing this build) communicates
in Egyptian Arabic. The web UI (`server/static/index.html`) is Arabic-first
and RTL. The **Windows installer UI is deliberately in English** (an explicit
earlier decision — don't "fix" that). The PC program stays signed in
indefinitely once a phone has scanned the QR code (`Max-Age=315360000` cookie,
~10 years) until the user explicitly logs out — also a deliberate decision,
not an oversight.

## Repo layout

```
server/          Node.js source for the PC program (THE thing that runs)
  server.js        HTTP + WebSocket server, no Express
  clipboard.js     Clipboard-sync module (PC<->phone)
  remote.js        Remote mouse/keyboard control module (Windows only)
  static/index.html  The whole web UI (chat page served to both phone and PC browser)
  package.json
installer/       Windows installer build inputs (NSIS)
  installer.nsi, icon.ico, *.vbs, README.txt
releases/        Built, ready-to-download binaries — these are what the
                 GitHub Actions workflow actually publishes as a GitHub
                 Release. Nothing in CI builds from source (see below).
.github/workflows/release.yml   Fires on push to releases/** and republishes
                                 whatever is in releases/ as a new release
                                 tagged pc-<run_number>.
```

**Important:** the release workflow does **not** compile anything. Building is
done locally (in whatever environment has Node + `pkg` + `makensis`), and only
the finished binaries get committed into `releases/` and pushed. That push is
what triggers the GitHub Release. If you change `server/*`, nothing is
released until you rebuild and copy the new binaries into `releases/`.

Until this round, `server/` and `installer/` did not exist in this repo at
all — the actual editable source only lived in a throwaway cloud sandbox
working directory and was never committed anywhere. That has now been fixed;
this is also why the git history before this commit only has release
artifacts and no source diffs for most of the project's life.

## How to build and release a new version

```bash
cd server
npm install
npx @yao-pkg/pkg . \
  --targets node22-win-x64,node22-macos-x64,node22-macos-arm64,node22-linux-x64,node22-linux-arm64 \
  --out-path ../builds --no-bytecode --public --no-signature
```

**The `--no-bytecode --public` flags are not optional.** An earlier build
without them produced a Windows binary that crashed before opening a window —
this was debugged at length; don't drop those flags.

Windows installer (needs `makensis` / NSIS, normally only runs on a machine
that has it, or in CI if you add a step for it):

```bash
cd installer
cp ../builds/phonechat-win-x64.exe PhoneChat.exe   # pkg output renamed
makensis installer.nsi    # -> PhoneChat-Setup.exe
```

macOS/Linux: rename each pkg output binary to `PhoneChat`, zip it with a
short platform README (unsigned-binary / Gatekeeper note for macOS, `chmod +x`
note for Linux — see existing zips already in `releases/` for the pattern).

Then:
```bash
cp installer/PhoneChat-Setup.exe releases/
cp <macOS/Linux zips> releases/
git add releases/
git commit -m "..."
git push   # triggers the release workflow -> new GitHub Release pc-N
```

## Architecture notes (server.js)

- Plain `http`/`https` + `ws`, no framework.
- Auth: a random token (`data/config.json`) is embedded in the QR code URL
  (`?t=TOKEN`). Visiting that URL sets an `pc_token` cookie; everything else
  requires that cookie (`isAuthed`). WebSocket upgrades on `/ws` check the
  same cookie.
- `pickAppDir()`: when run as a `pkg` binary, `data/` and `received/` are
  created **directly next to the executable** (`path.dirname(process.execPath)`),
  not in a subfolder — don't assume otherwise when testing or scripting
  around it.
- Messages are appended as JSON lines to `data/history.jsonl`. `broadcast()`
  fans out every state change to all connected WebSocket clients as one of:
  `msg`, `deleted`, `presence`, `remote_state`, `clipboard_state`, `clipboard`.
- `/api/history?since=<ms>` returns only messages newer than that timestamp
  (strict `>`, not `>=`) — added so the Android background-notification
  service doesn't have to re-read the whole history on every poll.
- File upload (`/upload`, POST) streams the raw request body straight to disk
  (no multipart parsing needed — the client sends one file per request with
  `name`/`mime`/`cid`/`sender` as query params). Download (`/files/<stored>`)
  supports HTTP Range for seeking/resuming.
- `remote.js`: lets the phone drive the PC's mouse/keyboard (and media keys)
  over WebSocket. **Windows-only** — spawns one persistent `powershell.exe`
  process running a small C# `SendInput` P/Invoke helper, fed one JSON command
  per line over stdin. Off by default every process start; never persists.
- `clipboard.js`: two-way clipboard sync, also off by default every start.
  PC→phone polls the OS clipboard every 1500ms by **shelling out** to
  `powershell.exe`/`pbpaste`/`xclip` (deliberately not a native npm module —
  native addons don't survive `pkg` packaging reliably). Phone→PC arrives as
  a WS message and is written to the OS clipboard, then re-broadcast to other
  clients. A `lastText` guard on both sides prevents echo loops. Handles the
  "no clipboard tool installed" case gracefully (doesn't crash the server).

## Current status (as of the last working round)

- Released (`pc-3`): Windows installer + macOS Intel/Apple Silicon + Linux
  x64/arm64. **This release predates clipboard sync and the
  `/api/history?since=` change** — those are in `server/` now but have not
  been packaged into a release yet. Next PC release should be `pc-4` and
  should bundle: clipboard sync + `since` param, and ideally HTTPS (see
  below) in the same release rather than shipping another round of
  incremental releases.
- The Android side has matching unreleased work (clipboard bridge, photo
  crop, background notifications) sitting in commits that passed CI but were
  never packaged into an APK release — see `CLAUDE.md` in the
  `phonechat-android` repo.

## Pending: HTTPS + certificate pinning

This was the next planned feature and has **not been started**. The plan,
already thought through:

1. On first run, generate a self-signed TLS cert/key (a pure-JS library like
   `selfsigned` is the right call here — Node's built-in `crypto` can make RSA
   keys but has no X.509/ASN.1 cert-encoding API; shelling out to `openssl`
   isn't reliable since it's not guaranteed to be installed on the user's
   Windows machine). Persist the cert/key in `data/` so it's stable across
   restarts. Include the LAN IPs from `localIPs()` as SANs.
2. Switch `http.createServer` to `https.createServer({key, cert})`. The `ws`
   library attaches to any `http.Server`-compatible instance, so the
   WebSocket code needs no changes beyond that.
3. Compute the certificate's SHA-256 fingerprint and add it to the pairing
   URL alongside the token: `https://<ip>:<port>/?t=<token>&fp=<fingerprint>`.
4. On the Android side, the WebView will reject the self-signed cert by
   default (`onReceivedSslError`) — the fix is **certificate pinning**, not
   blindly calling `handler.proceed()` (that would silently disable TLS
   verification entirely and defeat the purpose). The exact technique,
   researched and confirmed workable: extract the raw cert bytes via
   `SslCertificate.saveState(cert).getByteArray("x509-certificate")`, hash
   them with SHA-256, and compare against the `fp` value pinned from the
   pairing URL. Only proceed on an exact match; otherwise cancel and tell the
   user to re-scan the QR code (same UX as an SSH host-key-changed warning —
   this is the *correct* behavior, not a bug, if the PC's cert ever changes).
5. Keep backward compatibility: a plain `http://` URL (no `fp` param) should
   skip pinning entirely — this lets old links / old PC builds keep working.
6. **Known, unavoidable trade-off to tell the user about:** the PC's own
   browser (opened automatically on startup) will also show a one-time
   "connection is not private" warning the first time, because it's a
   self-signed cert with no real CA — same as any home-lab tool (router admin
   pages, Pi-hole, etc.). There is no way around this without either a real
   CA (impossible for a private LAN app) or asking the user to install a
   custom root cert (too intrusive for this audience). Just disclose it.

## Testing status — read before assuming anything works

Built in a cloud sandbox with **no real Windows, macOS or Linux desktop and
no Android device/emulator**. What was actually verified vs. what was only
reasoned through:

- ✅ Verified: all 5 pkg cross-compiled binaries have correct native file
  formats (Mach-O/ELF/PE); the Linux x64 binary was actually run and served
  the page correctly end-to-end (login, static file, HTTP 200).
- ✅ Verified: clipboard-sync protocol (state broadcast, toggle on/off,
  phone→PC forwarding) via a custom multi-client WebSocket test script against
  a live server instance on Linux. Server doesn't crash when no clipboard
  tool (`xclip`/`pbcopy`/PowerShell) is present.
- ✅ Verified: `/api/history?since=` filtering via live curl tests.
- ❌ **Not verified on real hardware:** the Windows binary's actual behavior
  on Windows (installer flow, autostart, remote-control PowerShell bridge),
  the macOS binaries' actual execution (including the real Gatekeeper
  unsigned-binary prompt), and — most importantly — every Android-side
  feature that talks to this server (see the Android repo's CLAUDE.md).

If you now have access to a real Windows/macOS/Linux machine or an Android
device/emulator, **testing those is the highest-value thing you can do**
before writing more features — several of the above are "should work based on
careful reasoning" rather than "confirmed working."

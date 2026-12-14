# PhoneChat for PC

The PhoneChat desktop program, for Windows, macOS, and Linux. Download the
latest build for your system from this repo's **Releases** page (right side
of the GitHub page, or
https://github.com/adham206/phonechat-pc/releases):

- **Windows** — `PhoneChat-Setup.exe` (installer, with an optional
  "start with Windows" toggle)
- **macOS (Intel)** — `PhoneChat-macOS-Intel.zip`
- **macOS (Apple Silicon: M1/M2/M3)** — `PhoneChat-macOS-AppleSilicon.zip`
- **Linux (x86_64)** — `PhoneChat-Linux-x64.zip`
- **Linux (ARM64, e.g. Raspberry Pi)** — `PhoneChat-Linux-arm64.zip`

Each zip includes a README with run instructions. The macOS and Linux
builds are plain programs (not installers) — unzip and run; macOS will
ask you to allow it once since it isn't code-signed.

## Building from source

The Node.js source for the program lives in [`server/`](server/), and the
Windows installer build inputs live in [`installer/`](installer/). See
[`CLAUDE.md`](CLAUDE.md) for the full build/release process and architecture
notes. The companion Android app is in
[`adham206/phonechat-android`](https://github.com/adham206/phonechat-android).

# Changelog

One entry per released version of the desktop app, newest first. The version here, in `package.json` and in the
`v*` tag must match (build.yml checks the tag). Releasing: `docs/INFRA.md` "Releasing the desktop app".

## 0.1.0 (unreleased)

First closed-beta build.
- Electron 44 (Chromium security patches; Electron 35 was end-of-life), sandboxed renderer.
- Auto-update: Windows updates in the background and installs on restart; macOS shows a download link.
- Stopping a run is now recognised by type rather than by message text.

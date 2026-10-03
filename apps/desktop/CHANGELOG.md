# Changelog

One entry per released version of the desktop app, newest first. The version here, in `package.json` and in the
`v*` tag must match (build.yml checks the tag). Releasing: `docs/INFRA.md` "Releasing the desktop app".

## 1.0.1

First closed-beta release (1.0.0 was built but never published).
- Panel detection runs our own model: YOLOX-S at 1280×256, trained on hand-corrected chapters (plan 14). It
  replaces `best.onnx`, and older app builds can't run it, so this version is the minimum the server accepts.
- Face and speech-bubble detection run our own model (facebubble); the video frame of each panel is chosen
  automatically and can be edited in the Frames tab.
- Electron 44 (Chromium security patches; Electron 35 was end-of-life), sandboxed renderer.
- Auto-update: Windows updates in the background and installs on restart; macOS shows a download link.
- Stopping a run is now recognised by type rather than by message text.

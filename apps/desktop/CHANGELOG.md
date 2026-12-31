# Changelog

One entry per released version of the desktop app, newest first. The version here, in `package.json` and in the
`v*` tag must match (build.yml checks the tag). Releasing: `docs/INFRA.md` "Releasing the desktop app".

## 1.1.1

Stable release of the 1.1 line.
- Vision gets its own review stop and a Vision view: check the panel reading before narration is written.
- OpenCode Go is a model provider, with live allowance meters on the Usage page; OpenCode is also a Connect harness.
- Dev labelling becomes one combined pass: speakers, Vision check, free text and panel rotation, with hand-drawn face tagging.
- Cast naming is manual only; automatic cast-resolve/enrollment was removed so only confirmed references enter the gallery.
- Vision sheet layout, denser batches, animated-panel frames, and the new panel detector/OCR/LaMa/aligner models.
- Stability and security fixes: safe model manifest URLs and paths, one clean retry on HTTP 416, immediate JWT
  revocation on ban/sign-out-everywhere, beta email throttling, visual-failure isolation, and stricter review/status checks.
- Series jobs wait for the last chapter's narration/video, story memory stays Gemini-compatible, and stop/cancel
  statuses no longer show false review checkpoints.
- New models published: panel-detector, frame-detector, facebubble, face-embed, text-detector, text-recognizer,
  lama, aligner-en, kokoro and kokoro-voices.

## 1.0.1

First closed-beta release (1.0.0 was built but never published).
- Panel detection runs our own model: YOLOX-S at 1280×256, trained on hand-corrected chapters (plan 14). It
  replaces `best.onnx`, and older app builds can't run it, so this version is the minimum the server accepts.
- Face and speech-bubble detection run our own model (facebubble); the video frame of each panel is chosen
  automatically and can be edited in the Frames tab.
- Electron 44 (Chromium security patches; Electron 35 was end-of-life), sandboxed renderer.
- Auto-update: Windows updates in the background and installs on restart; macOS shows a download link.
- Stopping a run is now recognised by type rather than by message text.

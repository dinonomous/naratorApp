"""timeline.json (2x screencast frames + zoom/speed events) -> 1920x1080 30fps MP4, no audio.

Zoom is a crop of the 2x frames, so it stays sharp up to 2x. Speed events retime the
footage: each output frame advances source time by rate/30 s.
"""
import cv2, json, sys, subprocess, bisect
import numpy as np

tl = json.load(open(sys.argv[1]))
out = sys.argv[2]
OW, OH, FPS, EASE = 1920, 1080, 30, 0.9

frames = tl["frames"]
ft = [f["t"] for f in frames]
ev = tl["events"]
t0 = next(e["t"] for e in ev if e["kind"] == "start")
t1 = next(e["t"] for e in ev if e["kind"] == "end")
zooms = [e for e in ev if e["kind"] == "zoom"]
speeds = [e for e in ev if e["kind"] == "speed"]


def rate_at(t):
    r = 1.0
    for e in speeds:
        if e["t"] <= t:
            r = e["rate"]
    return r


def ease(u):
    u = min(max(u, 0.0), 1.0)
    return 4 * u**3 if u < 0.5 else 1 - (-2 * u + 2) ** 3 / 2


def view_at(t):
    """(s, cx, cy) in CSS px, easing from the previous state over EASE s."""
    cur = (1.0, OW / 2, OH / 2)
    for e in zooms:
        if e["t"] > t:
            break
        u = ease((t - e["t"]) / EASE)
        cur = tuple(a + (b - a) * u for a, b in zip(cur, (e["s"], e["x"], e["y"])))
    return cur


SH, SW = cv2.imread(frames[0]["f"]).shape[:2]
k = SW / OW  # source px per CSS px

enc = subprocess.Popen(
    ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{OW}x{OH}", "-r", str(FPS), "-i", "-",
     "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out],
    stdin=subprocess.PIPE,
)
cache = {}
t, n = t0, 0
while t < t1:
    i = max(0, bisect.bisect_right(ft, t) - 1)
    if i not in cache:
        cache.clear()
        cache[i] = cv2.imread(frames[i]["f"])
    s, cx, cy = view_at(t)
    vw, vh = OW / s, OH / s
    x0 = min(max(cx - vw / 2, 0), OW - vw)
    y0 = min(max(cy - vh / 2, 0), OH - vh)
    a = OW / (vw * k)
    M = np.array([[a, 0, -x0 * k * a], [0, a, -y0 * k * a]])
    enc.stdin.write(cv2.warpAffine(cache[i], M, (OW, OH), flags=cv2.INTER_AREA if a < 1 else cv2.INTER_CUBIC).tobytes())
    n += 1
    t += rate_at(t) / FPS
enc.stdin.close()
enc.wait()
print(f"rendered {n} frames ({n / FPS:.1f} s) from {len(frames)} captured over {t1 - t0:.1f} s; source {SW}x{SH}")

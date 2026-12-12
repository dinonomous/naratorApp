import { useEffect, useRef, useState } from 'react'
import { reportError } from '@/lib/report'
import { Film, Loader2, MonitorPlay } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { OUT_H, OUT_W } from '~/features/video/kenBurnsGeometry'
import { buildScene, sampleScene } from '~/features/video/scene'
import { frameAt } from '~/shared/media/panelAnimation'
import { buildBackdrop, drawScene } from './previewCompositor'
import { formatTime } from './EditorTimeline'
import type { PlaybackClip } from './usePlayback'

export interface MonitorClip extends PlaybackClip {
  imageUrl: string | null
  /** An animated panel's framed frames (a looping WebP); the export loops them over the clip. Null = still. */
  animationUrl: string | null
  narration: string | null
  /** The panel crop's own pixel size — what the render feeds the geometry. */
  panelWidth: number
  panelHeight: number
}

/**
 * Playback resolutions, as an NLE offers them. Full is always used when
 * playback stops, so a paused frame can be inspected at full detail while
 * playback itself stays smooth (Premiere's split playback/pause resolution,
 * with one control instead of two).
 */
const RESOLUTIONS = [
  { scale: 1, label: 'Full' },
  { scale: 0.5, label: '1/2' },
]

/** Cheap LRU-ish caps — enough for the current clip plus what's coming. */
const BITMAP_CACHE_MAX = 8
const BACKDROP_CACHE_MAX = 3

/** A decoded animated panel: every frame as a bitmap, and how long each shows. */
interface Animation {
  frames: ImageBitmap[]
  delaysMs: number[]
}

/** Decodes an animated WebP frame by frame (WebCodecs' ImageDecoder), so the monitor can pick any frame for a time. */
async function decodeAnimation(url: string): Promise<Animation> {
  const blob = await fetch(url).then((r) => r.blob())
  const decoder = new ImageDecoder({ data: blob.stream(), type: blob.type || 'image/webp' })
  try {
    await decoder.tracks.ready
    const count = decoder.tracks.selectedTrack?.frameCount ?? 1
    const frames: ImageBitmap[] = []
    const delaysMs: number[] = []
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i })
      delaysMs.push((image.duration ?? 100_000) / 1000)
      frames.push(await createImageBitmap(image))
      image.close()
    }
    return { frames, delaysMs }
  } finally {
    decoder.close()
  }
}

/** Drops the oldest entries once `map` outgrows `max`. */
function evict<T>(map: Map<string, T>, max: number, close?: (value: T) => void): void {
  while (map.size > max) {
    const [oldest] = map.keys()
    const value = map.get(oldest)
    if (value !== undefined) close?.(value)
    map.delete(oldest)
  }
}

/**
 * The program monitor: what the video stage will actually export, composited
 * live from the panel crops instead of encoded.
 *
 * Everything positional comes from the render's own scene description
 * (`buildScene` in scene.ts), so this cannot drift into being a
 * prettier-but-different picture — see tools/checks/scene.check.ts.
 */
export function ProgramMonitor({
  clips,
  currentIndex,
  playhead,
  playing,
  videoUrl,
}: {
  clips: MonitorClip[]
  currentIndex: number
  playhead: number
  playing: boolean
  /** The encoded chapter video, when one has been rendered. */
  videoUrl: string | null
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bitmaps = useRef(new Map<string, ImageBitmap>())
  const animations = useRef(new Map<string, Animation>())
  const backdrops = useRef(new Map<string, HTMLCanvasElement>())
  const pending = useRef(new Set<string>())

  const [playbackScale, setPlaybackScale] = useState(0.5)
  const [showRender, setShowRender] = useState(false)
  const [loadedTick, setLoadedTick] = useState(0)

  const clip = clips[currentIndex] ?? null
  const scale = playing ? playbackScale : 1

  // Decode off the main thread and hold the bitmap: at 24fps a fresh decode per
  // frame would dominate everything else the monitor does.
  useEffect(() => {
    let cancelled = false
    const wanted = [clip, clips[currentIndex + 1], clips[currentIndex + 2]].map((c) => c?.imageUrl).filter((u): u is string => !!u)

    for (const url of wanted) {
      if (bitmaps.current.has(url) || pending.current.has(url)) continue
      pending.current.add(url)
      fetch(url)
        .then((r) => r.blob())
        .then(createImageBitmap)
        .then((bmp) => {
          pending.current.delete(url)
          if (cancelled) return bmp.close()
          bitmaps.current.set(url, bmp)
          evict(bitmaps.current, BITMAP_CACHE_MAX, (b) => b.close())
          setLoadedTick((n) => n + 1)
        })
        .catch((err) => {
          reportError('Monitor could not load a panel image', err, { toast: false })
          pending.current.delete(url)
        })
    }

    const wantedAnimations = [clip, clips[currentIndex + 1]].map((c) => c?.animationUrl).filter((u): u is string => !!u)
    for (const url of wantedAnimations) {
      if (animations.current.has(url) || pending.current.has(url)) continue
      pending.current.add(url)
      decodeAnimation(url)
        .then((anim) => {
          pending.current.delete(url)
          if (cancelled) return anim.frames.forEach((f) => f.close())
          animations.current.set(url, anim)
          // Frames are heavy (a bitmap each): hold the current and the next animated clip only.
          evict(animations.current, 2, (a) => a.frames.forEach((f) => f.close()))
          setLoadedTick((n) => n + 1)
        })
        .catch((err) => {
          reportError('Monitor could not load an animated panel', err, { toast: false })
          pending.current.delete(url)
        })
    }

    return () => {
      cancelled = true
    }
  }, [clip, clips, currentIndex])

  // One composited frame. Runs on every playhead change — which, during
  // playback, is once per animation frame.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || showRender) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const w = Math.round(OUT_W * scale)
    const h = Math.round(OUT_H * scale)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }

    if (!clip || !clip.imageUrl || !clip.panelWidth || !clip.panelHeight) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, w, h)
      return
    }

    const t = Math.max(0, Math.min(clip.duration, playhead - clip.start))
    // An animated panel draws the frame the export shows at t (frameAt is the render's own timing); its backdrop, like
    // the export's, is frame one. Until the frames decode, the still stands in.
    const anim = clip.animationUrl ? animations.current.get(clip.animationUrl) : undefined
    const still = anim?.frames[0] ?? bitmaps.current.get(clip.imageUrl)
    const source = anim ? anim.frames[frameAt(t * 1000, anim.delaysMs)] : still
    if (!source || !still) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, w, h)
      return
    }

    // The clip's look, from the render's own module — the video stage builds
    // the very same scene for ffmpeg (main/features/video/scene.ts).
    const scene = buildScene(clip.panelWidth, clip.panelHeight, clip)

    // The backdrop never moves within a clip, so it is built once per
    // clip-and-resolution rather than per frame — the blur is the expensive part.
    const key = `${clip.panelId}:${anim ? clip.animationUrl : clip.imageUrl}:${scale}`
    let backdrop = backdrops.current.get(key)
    if (!backdrop) {
      backdrop = buildBackdrop(still, scene, scale)
      backdrops.current.set(key, backdrop)
      evict(backdrops.current, BACKDROP_CACHE_MAX)
    }

    drawScene(ctx, { scene, frame: sampleScene(scene, t), backdrop, source, scale })
  }, [clip, playhead, scale, showRender, loadedTick])

  // Bitmaps are GPU-backed; dropping the component without closing them leaks.
  useEffect(() => {
    const held = bitmaps.current
    const heldAnimations = animations.current
    return () => {
      for (const bmp of held.values()) bmp.close()
      held.clear()
      for (const anim of heldAnimations.values()) anim.frames.forEach((f) => f.close())
      heldAnimations.clear()
    }
  }, [])

  const waiting = !!clip?.imageUrl && !bitmaps.current.has(clip.imageUrl)

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-black/40">
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4">
        {showRender && videoUrl ? (
          <video src={videoUrl} controls className="max-h-full max-w-full" />
        ) : (
          <>
            <canvas ref={canvasRef} className="max-h-full max-w-full bg-black" style={{ aspectRatio: `${OUT_W} / ${OUT_H}` }} />
            {waiting && <Loader2 className="absolute size-5 animate-spin text-muted-foreground" aria-label="Loading panel" />}
            {clips.length === 0 && (
              <p className="absolute text-sm text-muted-foreground">Nothing to preview — no panel in this chapter has narration yet.</p>
            )}
          </>
        )}
      </div>

      {/* Monitor bar: what you're looking at, where you are, how sharp it is. */}
      <div className="flex shrink-0 items-center gap-1.5 border-t bg-sidebar px-2 py-1.5">
        <div className="flex items-center gap-0.5 rounded-md border bg-background/60 p-0.5">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={!showRender}
            className={cn('h-7 gap-1.5 px-2 text-xs text-muted-foreground', !showRender && 'bg-primary/15 text-foreground')}
            onClick={() => setShowRender(false)}
            title="Live preview — composited from the current panels"
          >
            <MonitorPlay className="size-3.5" />
            Preview
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={showRender}
            disabled={!videoUrl}
            className={cn('h-7 gap-1.5 px-2 text-xs text-muted-foreground', showRender && 'bg-primary/15 text-foreground')}
            onClick={() => setShowRender(true)}
            title={videoUrl ? 'The encoded chapter video' : 'No render yet'}
          >
            <Film className="size-3.5" />
            Render
          </Button>
        </div>

        {clip && !showRender && (
          <span className="font-mono text-[11px] text-muted-foreground">
            panel {clip.panelIndex} · {clip.emotion}
            {clip.estimated && ' · estimated timing'}
          </span>
        )}

        <span className="ml-auto font-mono text-xs tabular-nums">{formatTime(playhead)}</span>

        {!showRender && (
          <div className="flex items-center gap-0.5 rounded-md border bg-background/60 p-0.5">
            {RESOLUTIONS.map((r) => (
              <Button
                key={r.label}
                size="sm"
                variant="ghost"
                aria-pressed={playbackScale === r.scale}
                title={`Playback resolution ${r.label} — paused frames always draw at Full`}
                onClick={() => setPlaybackScale(r.scale)}
                className={cn(
                  'h-7 px-2 font-mono text-[11px] text-muted-foreground',
                  playbackScale === r.scale && 'bg-primary/15 text-foreground',
                )}
              >
                {r.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { reportError } from '@/lib/report'
import {
  ArrowLeftRight,
  ArrowUpDown,
  Gauge,
  Loader2,
  Pause,
  Play,
  Square,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { MonitorClip } from '@/components/editor/ProgramMonitor'
import { buildBackdrop, drawScene } from '@/components/editor/previewCompositor'
import { usePlayback } from '@/components/editor/usePlayback'
import { formatTime } from '@/components/editor/EditorTimeline'
import { cn } from '@/lib/utils'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { planClips } from '~/features/video/clipPlan'
import { buildScene, sampleScene } from '~/features/video/scene'
import { OUT_H, OUT_W } from '~/features/video/kenBurnsGeometry'
import { VIDEO_EFFECTS, VIDEO_EFFECT_INFO, type VideoEffect } from '~/features/video/effects'

type Chapter = RouterOutputs['chapters']['getByNumber']
type Panel = RouterOutputs['panels']['listForChapter'][number]
/** The pool only ever holds a real effect, never the 'auto' fallback. */
type PoolEffect = (typeof VIDEO_EFFECTS)[number]

const EFFECT_ICON: Record<PoolEffect, LucideIcon> = {
  none: Square,
  'push-in': ZoomIn,
  'pull-back': ZoomOut,
  sweep: ArrowLeftRight,
  'vertical-pan': ArrowUpDown,
  'fast-slow-pullback': Gauge,
}

const PREVIEW_SCALE = 0.3

/** A minimal canvas preview — just the picture, no transport chrome. */
function EffectPreviewCanvas({ clip, playhead }: { clip: MonitorClip | null; playhead: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bitmapRef = useRef<{ url: string; bitmap: ImageBitmap } | null>(null)
  const backdropRef = useRef<{ url: string; canvas: HTMLCanvasElement } | null>(null)
  const [tick, setTick] = useState(0)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!clip?.imageUrl || bitmapRef.current?.url === clip.imageUrl) return
    let cancelled = false
    setLoading(true)
    fetch(clip.imageUrl)
      .then((r) => r.blob())
      .then(createImageBitmap)
      .then((bmp) => {
        if (cancelled) return bmp.close()
        bitmapRef.current?.bitmap.close()
        bitmapRef.current = { url: clip.imageUrl!, bitmap: bmp }
        setLoading(false)
        setTick((n) => n + 1)
      })
      .catch((err) => {
        reportError('Could not load the panel image for the preview', err)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [clip?.imageUrl])

  useEffect(() => {
    const held = bitmapRef
    return () => held.current?.bitmap.close()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const w = Math.round(OUT_W * PREVIEW_SCALE)
    const h = Math.round(OUT_H * PREVIEW_SCALE)
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const bitmap = bitmapRef.current
    if (!clip || !clip.panelWidth || !clip.panelHeight || !bitmap) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, w, h)
      return
    }
    const scene = buildScene(clip.panelWidth, clip.panelHeight, clip)
    if (backdropRef.current?.url !== bitmap.url) {
      backdropRef.current = { url: bitmap.url, canvas: buildBackdrop(bitmap.bitmap, scene, PREVIEW_SCALE) }
    }
    const t = Math.max(0, Math.min(clip.duration, playhead))
    drawScene(ctx, {
      scene,
      frame: sampleScene(scene, t),
      backdrop: backdropRef.current!.canvas,
      source: bitmap.bitmap,
      scale: PREVIEW_SCALE,
    })
  }, [clip, playhead, tick])

  return (
    <div className="relative">
      <canvas ref={canvasRef} className="w-full bg-black" style={{ aspectRatio: `${OUT_W} / ${OUT_H}` }} />
      {loading && <Loader2 className="absolute inset-0 m-auto size-5 animate-spin text-muted-foreground" />}
    </div>
  )
}

/**
 * Effects picker: a pool of presets, checked in, gets randomly assigned one
 * scene at a time on Apply. Opened from the video stage's own pane — see
 * chapter.tsx's `case 'video':`. Preview reuses the render's own scene.ts
 * (buildScene/sampleScene, via EffectPreviewCanvas above), so it can't show
 * a look the export won't.
 */
export function EffectsDialog({
  open,
  onOpenChange,
  chapter,
  panels,
  onApplied,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  chapter: Chapter
  panels: Panel[]
  onApplied: () => void | Promise<void>
}) {
  const [pool, setPool] = useState<Set<PoolEffect>>(new Set())
  const [previewEffect, setPreviewEffect] = useState<VideoEffect>(VIDEO_EFFECTS[0])
  const [scope, setScope] = useState<'series' | 'chapter'>('series')
  const [applying, setApplying] = useState(false)

  const plan = useMemo(
    () =>
      planClips(
        panels.map((p) => ({
          panelId: p.id,
          panelIndex: p.panelIndex,
          narration: p.narration,
          emotion: p.emotion,
          audioDurationSeconds: p.durationSeconds,
          appliedPause: p.appliedPause,
          hasBbox: p.bboxX1 !== null && p.bboxY1 !== null && p.bboxX2 !== null && p.bboxY2 !== null,
          effect: p.videoEffect,
        })),
      ),
    [panels],
  )

  const byId = useMemo(() => new Map(panels.map((p) => [p.id, p])), [panels])
  // Always the chapter's first scene — there's no scene picker.
  const previewPlanned = plan.clips[0] ?? null
  const previewPanel = previewPlanned ? byId.get(previewPlanned.panelId) : null

  const previewClips = useMemo<MonitorClip[]>(() => {
    if (!previewPlanned || !previewPanel) return []
    return [
      {
        ...previewPlanned,
        start: 0,
        effect: previewEffect,
        audioUrl: previewPanel.audioUrl,
        imageUrl: previewPanel.framedImageUrl,
        narration: previewPanel.narration,
        panelWidth: previewPanel.framedWidth,
        panelHeight: previewPanel.framedHeight,
      },
    ]
  }, [previewPlanned, previewPanel, previewEffect])

  const previewDuration = previewClips[0]?.duration ?? 0
  const { playhead, playing, seek, toggle } = usePlayback(previewClips, previewDuration)

  // usePlayback stops (correctly) once playhead reaches the end and never
  // rewinds on its own — fine for the real timeline, but this preview is a
  // single ~5s loop the user replays over and over while comparing effects.
  // Without this, pressing play again at the end does nothing: the tick loop
  // sees playhead already at the end and stops it right back.
  const playOrReplay = () => {
    if (!playing && playhead >= previewDuration - 0.01) seek(0)
    toggle()
  }

  // Jump back to the head whenever what's being previewed changes, so
  // switching cards always shows the effect from its start.
  useEffect(() => {
    seek(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seek is re-created whenever the clips change; depending on it would rewind a playing preview
  }, [previewEffect, previewPlanned?.panelId])

  // Re-open clean each time, rather than remembering the last session's pool.
  useEffect(() => {
    if (open) {
      setPool(new Set())
      setScope('series')
    }
  }, [open])

  const toggleEffect = (effect: PoolEffect) => {
    setPool((prev) => {
      const next = new Set(prev)
      if (next.has(effect)) next.delete(effect)
      else next.add(effect)
      return next
    })
  }

  const apply = async () => {
    if (pool.size === 0) return
    setApplying(true)
    try {
      const { count, previous } = await getTrpc().video.effects.apply.mutate({
        chapterId: chapter.id,
        scope,
        pool: [...pool],
      })
      toast.success(`Applied effects to ${count} scene${count === 1 ? '' : 's'}`, {
        action: {
          label: 'Undo',
          onClick: () => {
            const assignments = previous.map((p) => ({ panelId: p.panelId, effect: p.previous }))
            getTrpc()
              .video.effects.restore.mutate({ assignments })
              .then(() => onApplied())
          },
        },
      })
      await onApplied()
      onOpenChange(false)
    } catch (err) {
      toast.error('Could not apply effects', { description: String(err) })
    } finally {
      setApplying(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>Effects</DialogTitle>
          <DialogDescription>
            Scope: all {plan.clips.length} scene{plan.clips.length === 1 ? '' : 's'}. Choose one or more effects.
            Each scene randomly uses one of your selected effects.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-6 sm:grid-cols-[1fr_24rem]">
          <div className="grid grid-cols-3 gap-3">
            {VIDEO_EFFECTS.map((effect) => {
              const Icon = EFFECT_ICON[effect]
              return (
                <button
                  key={effect}
                  type="button"
                  onClick={() => setPreviewEffect(effect)}
                  className={cn(
                    'flex flex-col items-start gap-3 rounded-lg border p-4 text-left text-xs transition-colors',
                    previewEffect === effect ? 'border-primary bg-primary/5' : 'hover:bg-accent',
                  )}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="flex size-16 items-center justify-center rounded-md bg-muted">
                      <Icon className="size-6 text-muted-foreground" />
                    </span>
                    <Checkbox
                      checked={pool.has(effect)}
                      onCheckedChange={() => toggleEffect(effect)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </div>
                  <span className="font-medium">{VIDEO_EFFECT_INFO[effect].label}</span>
                </button>
              )
            })}
          </div>

          <div className="flex flex-col gap-3">
            <div className="overflow-hidden rounded-lg border bg-black">
              {previewClips.length > 0 ? (
                <EffectPreviewCanvas clip={previewClips[0]} playhead={playhead} />
              ) : (
                <p className="flex h-56 items-center justify-center p-4 text-center text-xs text-muted-foreground">
                  No scenes to preview yet.
                </p>
              )}
            </div>

            <div className="flex items-center gap-3">
              <Button
                size="icon"
                variant="secondary"
                className="size-9 shrink-0"
                onClick={playOrReplay}
                disabled={previewClips.length === 0}
              >
                {playing ? <Pause /> : <Play />}
              </Button>
              <input
                type="range"
                min={0}
                max={previewDuration}
                step={0.01}
                value={playhead}
                onChange={(e) => seek(Number(e.target.value))}
                disabled={previewClips.length === 0}
                className="h-1 flex-1 accent-primary"
              />
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {formatTime(playhead)} / {formatTime(previewDuration)}
              </span>
            </div>
          </div>
        </div>

        <DialogFooter className="items-center gap-3 sm:justify-between">
          <p className="text-[11px] text-muted-foreground">Applying replaces existing effects. You can undo it.</p>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-0.5 rounded-md border p-0.5">
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={scope === 'series'}
                className={cn('h-8 px-3 text-xs', scope === 'series' && 'bg-primary/15')}
                onClick={() => setScope('series')}
              >
                Whole series
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={scope === 'chapter'}
                className={cn('h-8 px-3 text-xs', scope === 'chapter' && 'bg-primary/15')}
                onClick={() => setScope('chapter')}
              >
                This chapter only
              </Button>
            </div>
            <Button onClick={apply} disabled={pool.size === 0 || applying}>
              Apply
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

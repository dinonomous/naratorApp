import { useEffect, useRef, useState } from 'react'
import { Disc3, Eraser, Music, Pause, Play, SkipBack, SkipForward, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { layerDuration, trackCount, type AudioLayerClip } from '~/features/video/audioMix'
import type { PlaybackLayer } from './usePlayback'
import { ASSET_DRAG_TYPE } from './AssetBin'

/** A subset of the editor's `MonitorClip`, so the page passes its plan straight through. */
export type Clip = {
  panelId: number
  panelIndex: number
  /** Seconds from the start of the chapter. */
  start: number
  duration: number
  /** Leading silence: the picture moves, the narration hasn't started. */
  pause: number
  /** Duration came from a word-count estimate, not a synthesized wav. */
  estimated: boolean
  imageUrl: string | null
  audioUrl: string | null
  narration: string | null
}

export function formatTime(seconds: number) {
  const s = Math.max(0, seconds)
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`
}

/** Height of one sound row, in px — drag this far vertically to change track. */
const LAYER_ROW_PX = 40

/** Transport + ruler + the panel and narration tracks, before any sound rows. */
const TIMELINE_BASE_PX = 184
/** Beyond this the strip scrolls instead of eating the monitor. */
const TIMELINE_MAX_PX = 400

/**
 * Every used track plus one spare to drop onto. Shared with `timelineHeight`:
 * when these disagreed the spare row rendered below the viewport, undroppable.
 */
export function soundRowCount(layers: AudioLayerClip[]): number {
  return trackCount(layers) + 1
}

/** How tall the strip wants to be for `layers` — the page sizes its slot with this. */
export function timelineHeight(layers: AudioLayerClip[]): number {
  return Math.min(TIMELINE_MAX_PX, TIMELINE_BASE_PX + soundRowCount(layers) * LAYER_ROW_PX)
}

/** Coarsest tick step that still leaves ~64px between labels. */
const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
const tickStep = (pxPerSec: number) => STEPS.find((s) => s * pxPerSec >= 64) ?? 600

/**
 * The NLE strip: ruler, panel track, narration track and sound rows on one
 * scale, with a draggable playhead. Position is the only selection — the clip
 * under the playhead is the current clip.
 */
export function EditorTimeline({
  clips,
  layers,
  total,
  playhead,
  playing,
  pxPerSec,
  selectedLayerId,
  onSeek,
  onTogglePlay,
  onStep,
  onZoom,
  onSelectLayer,
  onMoveLayer,
  onDropAsset,
  onScoreMusic,
  onClearMusic,
  scoring,
}: {
  clips: Clip[]
  layers: PlaybackLayer[]
  total: number
  playhead: number
  playing: boolean
  pxPerSec: number
  selectedLayerId: number | null
  onSeek: (seconds: number) => void
  onTogglePlay: () => void
  onStep: (direction: -1 | 1) => void
  onZoom: (pxPerSec: number) => void
  onSelectLayer: (id: number | null) => void
  onMoveLayer: (id: number, startSeconds: number, track: number) => void
  /** A bin item dropped onto a sound track, at the time and row it landed on. */
  onDropAsset: (assetId: string, startSeconds: number, track: number) => void
  /** Lay music beds under the chapter from the emotion tags — replaces the last score. */
  onScoreMusic: () => void
  onClearMusic: () => void
  scoring: boolean
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)

  // Where a layer is being dragged to, before it is committed. Local so the
  // clip follows the pointer without a round-trip to the DB per frame.
  const [drag, setDrag] = useState<{ id: number; start: number; track: number } | null>(null)
  const dragOrigin = useRef<{ x: number; y: number; start: number; track: number } | null>(null)

  const rows = soundRowCount(layers)

  // Where a dragged bin item would land, drawn as a ghost so the drop is aimed
  // rather than guessed.
  const [dropHint, setDropHint] = useState<{ start: number; track: number } | null>(null)

  const width = Math.max(total * pxPerSec, 1)
  const step = tickStep(pxPerSec)
  const ticks = Array.from({ length: Math.ceil(total / step) + 1 }, (_, i) => i * step)

  // Keep the playhead on screen while it runs, without fighting a manual scroll
  // that still has it in view.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const x = playhead * pxPerSec
    if (x < el.scrollLeft + 40 || x > el.scrollLeft + el.clientWidth - 40) {
      el.scrollLeft = x - el.clientWidth / 2
    }
  }, [playhead, pxPerSec])

  const seekFromEvent = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect) return
    onSeek(Math.min(total, Math.max(0, (clientX - rect.left) / pxPerSec)))
  }

  const startScrub = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    onSelectLayer(null)
    seekFromEvent(e.clientX)
  }

  const beginLayerDrag = (e: React.PointerEvent, layer: PlaybackLayer) => {
    // Never scrub while grabbing a sound — the parent's pointerdown is a seek.
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    onSelectLayer(layer.id)
    dragOrigin.current = { x: e.clientX, y: e.clientY, start: layer.start, track: layer.track }
    setDrag({ id: layer.id, start: layer.start, track: layer.track })
  }

  const moveLayerDrag = (e: React.PointerEvent) => {
    const origin = dragOrigin.current
    if (!origin || !drag) return
    e.stopPropagation()
    const start = Math.max(0, origin.start + (e.clientX - origin.x) / pxPerSec)
    // A whole row of vertical travel moves the sound to the next track.
    const track = Math.max(0, origin.track + Math.round((e.clientY - origin.y) / LAYER_ROW_PX))
    setDrag({ id: drag.id, start, track })
  }

  const endLayerDrag = (e: React.PointerEvent) => {
    e.stopPropagation()
    if (drag && dragOrigin.current) {
      const moved = drag.start !== dragOrigin.current.start || drag.track !== dragOrigin.current.track
      if (moved) onMoveLayer(drag.id, drag.start, drag.track)
    }
    dragOrigin.current = null
    setDrag(null)
  }

  return (
    <div className="flex min-h-0 flex-col border-t bg-sidebar">
      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5">
        <Button variant="ghost" size="icon" className="size-8" onClick={() => onStep(-1)} aria-label="Previous panel">
          <SkipBack className="size-4" />
        </Button>
        <Button variant="ghost" size="icon" className="size-8" onClick={onTogglePlay} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </Button>
        <Button variant="ghost" size="icon" className="size-8" onClick={() => onStep(1)} aria-label="Next panel">
          <SkipForward className="size-4" />
        </Button>

        <span className="ml-2 font-mono text-xs tabular-nums text-foreground">{formatTime(playhead)}</span>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">/ {formatTime(total)}</span>

        <div className="ml-3 flex items-center gap-1">
          {/* DISABLED with the music stage — the handlers below still work, so
              restoring music is uncommenting this block and STAGE_ORDER.
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
            onClick={onScoreMusic}
            disabled={scoring}
            title="Score this chapter: lay music under each run of panels from its emotion tags. Replaces the last score; hand-placed sounds are left alone."
          >
            <Disc3 className={cn('size-3.5', scoring && 'animate-spin')} />
            Score
          </Button>

          {layers.some((l) => l.musicEmotion) && (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              onClick={onClearMusic}
              title="Remove the music beds (hand-placed sounds stay)"
            >
              <Eraser className="size-3.5" />
            </Button>
          )} */}
        </div>

        <div className="ml-auto flex items-center gap-1">
          <ZoomOut className="size-3.5 text-muted-foreground" />
          <input
            type="range"
            min={4}
            max={160}
            step={1}
            value={pxPerSec}
            onChange={(e) => onZoom(Number(e.target.value))}
            className="h-1 w-32 accent-primary"
            aria-label="Timeline zoom"
          />
          <ZoomIn className="size-3.5 text-muted-foreground" />
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto custom-scrollbar">
        <div
          ref={trackRef}
          className="relative h-full min-w-full select-none"
          style={{ width }}
          onPointerDown={startScrub}
          onPointerMove={(e) => e.buttons === 1 && seekFromEvent(e.clientX)}
        >
          <div className="relative h-6 border-b bg-background/40">
            {ticks.map((t) => (
              <div key={t} className="absolute top-0 h-full border-l border-border" style={{ left: t * pxPerSec }}>
                <span className="pl-1 font-mono text-[10px] leading-6 text-muted-foreground">{formatTime(t)}</span>
              </div>
            ))}
          </div>

          <Track label="Panels" height="h-16">
            {clips.map((clip) => (
              <ClipBox key={clip.panelId} clip={clip} pxPerSec={pxPerSec} playhead={playhead}>
                {clip.imageUrl && (
                  <div
                    className="absolute inset-0 bg-cover bg-top opacity-45"
                    style={{ backgroundImage: `url(${clip.imageUrl})` }}
                  />
                )}
                <span className="relative px-1.5 py-1 text-[11px] font-medium">#{clip.panelIndex}</span>
              </ClipBox>
            ))}
          </Track>

          <Track label="Narration" height="h-11">
            {clips.map((clip) => (
              <ClipBox key={clip.panelId} clip={clip} pxPerSec={pxPerSec} playhead={playhead} tone="audio">
                {/* The render delays this clip's audio by `pause`, so the wave
                    doesn't start at the clip's left edge. */}
                {clip.pause > 0 && (
                  <div
                    className="absolute inset-y-0 left-0 border-r border-border/60 bg-background/40"
                    style={{ width: clip.pause * pxPerSec }}
                  />
                )}
                <span
                  className="relative truncate px-1.5 py-1 text-[11px] text-success/90"
                  style={{ marginLeft: clip.pause * pxPerSec }}
                >
                  {clip.audioUrl ? clip.narration ?? '' : 'not synthesized'}
                </span>
              </ClipBox>
            ))}
          </Track>

          {Array.from({ length: rows }, (_, row) => (
            <Track
              key={row}
              label={`Sound ${row + 1}`}
              height="h-10"
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(ASSET_DRAG_TYPE)) return
                // Only preventDefault marks this a valid drop target.
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
                const rect = trackRef.current?.getBoundingClientRect()
                if (rect) setDropHint({ start: Math.max(0, (e.clientX - rect.left) / pxPerSec), track: row })
              }}
              onDragLeave={() => setDropHint(null)}
              onDrop={(e) => {
                const assetId = e.dataTransfer.getData(ASSET_DRAG_TYPE)
                setDropHint(null)
                if (!assetId) return
                e.preventDefault()
                const rect = trackRef.current?.getBoundingClientRect()
                if (!rect) return
                onDropAsset(assetId, Math.max(0, (e.clientX - rect.left) / pxPerSec), row)
              }}
            >
              {dropHint?.track === row && (
                <div
                  className="pointer-events-none absolute inset-y-1 w-24 rounded border-2 border-dashed border-primary bg-primary/10"
                  style={{ left: dropHint.start * pxPerSec }}
                />
              )}
              {layers
                .filter((l) => (drag?.id === l.id ? drag.track : l.track) === row)
                .map((layer) => {
                  const start = drag?.id === layer.id ? drag.start : layer.start
                  const selected = selectedLayerId === layer.id
                  // A bed is scored, not placed — it reads differently.
                  const bed = layer.musicEmotion !== null
                  return (
                    <div
                      key={layer.id}
                      onPointerDown={(e) => beginLayerDrag(e, layer)}
                      onPointerMove={moveLayerDrag}
                      onPointerUp={endLayerDrag}
                      className={cn(
                        'absolute inset-y-1 flex cursor-grab items-center gap-1 overflow-hidden rounded border px-1.5',
                        'active:cursor-grabbing',
                        bed ? 'bg-primary/15' : 'bg-info/15',
                        selected
                          ? 'border-primary ring-1 ring-primary/50'
                          : bed
                            ? 'border-primary/40'
                            : 'border-info/40',
                      )}
                      style={{
                        left: start * pxPerSec,
                        width: Math.max(layerDuration(layer) * pxPerSec - 2, 6),
                      }}
                      title={
                        `${layer.label ?? 'sound'} · ${formatTime(start)} · ${layerDuration(layer).toFixed(1)}s · gain ${layer.gain.toFixed(2)}` +
                        (bed ? ` · music for ${layer.musicEmotion}` : '')
                      }
                    >
                      {bed ? (
                        <Disc3 className="size-3 shrink-0 text-primary" />
                      ) : (
                        <Music className="size-3 shrink-0 text-info" />
                      )}
                      <span className={cn('truncate text-[11px]', bed ? 'text-primary' : 'text-info')}>
                        {layer.label ?? 'sound'}
                      </span>
                      {bed && (
                        <span className="shrink-0 text-[10px] uppercase tracking-wide text-primary/70">
                          {layer.musicEmotion}
                        </span>
                      )}
                    </div>
                  )
                })}
            </Track>
          ))}

          <div
            className="pointer-events-none absolute inset-y-0 z-10 w-px bg-primary"
            style={{ left: playhead * pxPerSec }}
          >
            <div className="-ml-1.5 size-3 rounded-b-sm bg-primary" />
          </div>
        </div>
      </div>
    </div>
  )
}

function Track({
  label,
  height,
  children,
  ...dnd
}: {
  label: string
  height: string
  children: React.ReactNode
} & Pick<React.HTMLAttributes<HTMLDivElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>) {
  return (
    <div className={cn('relative border-b bg-background/20', height)} {...dnd}>
      <span className="pointer-events-none sticky left-0 z-[5] float-left px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  )
}

function ClipBox({
  clip,
  pxPerSec,
  playhead,
  tone = 'video',
  children,
}: {
  clip: Clip
  pxPerSec: number
  playhead: number
  tone?: 'video' | 'audio'
  children: React.ReactNode
}) {
  const active = playhead >= clip.start && playhead < clip.start + clip.duration
  return (
    <div
      className={cn(
        'absolute inset-y-1 flex overflow-hidden rounded border',
        tone === 'video' ? 'bg-card' : 'bg-success/10',
        active ? 'border-primary ring-1 ring-primary/50' : 'border-border',
        // Estimated until TTS runs; don't imply a runtime we can't know yet.
        clip.estimated && 'border-dashed',
      )}
      style={{ left: clip.start * pxPerSec, width: Math.max(clip.duration * pxPerSec - 2, 2) }}
      title={
        `Panel ${clip.panelIndex} · ${clip.duration.toFixed(1)}s` +
        (clip.pause > 0 ? ` (${clip.pause.toFixed(2)}s pause first)` : '') +
        (clip.estimated ? ' · estimated, not yet synthesized' : '')
      }
    >
      {children}
    </div>
  )
}

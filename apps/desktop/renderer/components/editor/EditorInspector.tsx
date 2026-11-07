import { useEffect, useState } from 'react'
import { Disc3, Loader2, Music, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import { MAX_GAIN } from '~/features/video/audioMix'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { formatTime } from './EditorTimeline'
import type { AudioLayerRow } from '@/hooks/useAudioLayers'

type Panel = RouterOutputs['panels']['listForChapter'][number]

/**
 * Properties for the placed sound under selection. Deliberately the same pane
 * as the panel inspector — one place that describes whatever is selected, the
 * way an NLE has one inspector rather than one per kind of thing.
 */
export function AudioLayerInspector({
  layer,
  onChange,
  onRemove,
}: {
  layer: AudioLayerRow
  onChange: (values: { startSeconds?: number; gain?: number; track?: number; clipSeconds?: number | null; fadeSeconds?: number }) => void
  onRemove: () => void
}) {
  const bed = layer.musicEmotion !== null
  // What is actually heard: the crop when there is one, the whole file when not.
  const length = layer.clipSeconds ?? layer.durationSeconds

  return (
    <div className="flex h-full flex-col overflow-y-auto custom-scrollbar rounded-lg border bg-card">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        {bed ? <Disc3 className="size-3.5 shrink-0 text-primary" /> : <Music className="size-3.5 shrink-0 text-info" />}
        <span className="truncate text-sm font-medium">{layer.label ?? 'Sound'}</span>
        {bed && <Badge variant="secondary">{layer.musicEmotion}</Badge>}
        <Badge variant="outline" className="ml-auto font-mono">
          {layer.durationSeconds ? `${layer.durationSeconds.toFixed(1)}s` : '—'}
        </Badge>
      </div>

      <div className="space-y-4 p-3">
        <Field label="Start">
          <div className="flex items-center gap-2">
            <input
              type="number"
              step={0.05}
              min={0}
              value={Number(layer.startSeconds.toFixed(2))}
              onChange={(e) => onChange({ startSeconds: Math.max(0, Number(e.target.value)) })}
              className="h-8 w-24 rounded-md border bg-background px-2 text-xs tabular-nums"
            />
            <span className="font-mono text-xs text-muted-foreground">{formatTime(layer.startSeconds)}</span>
          </div>
        </Field>

        <Field label={`Gain — ${layer.gain.toFixed(2)}x`}>
          <input
            type="range"
            min={0}
            max={MAX_GAIN}
            step={0.05}
            value={layer.gain}
            onChange={(e) => onChange({ gain: Number(e.target.value) })}
            className="h-1 w-full accent-primary"
            aria-label="Gain"
          />
          <p className="mt-1 text-[11px] leading-tight text-muted-foreground">
            Layers sum without normalising, so the narration keeps its level whatever you add here.
          </p>
        </Field>

        <Field label="Length">
          <div className="flex items-center gap-2">
            <input
              type="number"
              step={0.1}
              min={0.05}
              max={layer.durationSeconds ?? undefined}
              value={length !== null ? Number(length.toFixed(2)) : ''}
              onChange={(e) => {
                const next = Number(e.target.value)
                if (Number.isFinite(next) && next > 0) {
                  onChange({ clipSeconds: Math.min(next, layer.durationSeconds ?? next) })
                }
              }}
              className="h-8 w-24 rounded-md border bg-background px-2 text-xs tabular-nums"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={layer.clipSeconds === null}
              onClick={() => onChange({ clipSeconds: null })}
            >
              Whole file
            </Button>
          </div>
          <p className="mt-1 text-[11px] leading-tight text-muted-foreground">
            How much of the file plays. A bed is cropped to the run of panels it was scored for.
          </p>
          {(layer.sourceOffsetSeconds > 0 || layer.loopSeconds !== null) && (
            <p className="mt-1 text-[11px] leading-tight text-muted-foreground">
              {layer.sourceOffsetSeconds > 0 && `Starts ${layer.sourceOffsetSeconds.toFixed(1)}s into the file, past its silent lead-in. `}
              {layer.loopSeconds !== null && `Repeats a ${layer.loopSeconds.toFixed(1)}s region to fill the cue.`}
            </p>
          )}
        </Field>

        <Field label={`Fade — ${layer.fadeSeconds.toFixed(1)}s in and out`}>
          <input
            type="range"
            min={0}
            max={5}
            step={0.1}
            value={layer.fadeSeconds}
            onChange={(e) => onChange({ fadeSeconds: Number(e.target.value) })}
            className="h-1 w-full accent-primary"
            aria-label="Fade"
          />
        </Field>

        <Field label="Track">
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={layer.track === 0}
              onClick={() => onChange({ track: Math.max(0, layer.track - 1) })}
            >
              Up
            </Button>
            <span className="font-mono text-xs">{layer.track + 1}</span>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => onChange({ track: layer.track + 1 })}>
              Down
            </Button>
          </div>
        </Field>

        <Button
          size="sm"
          variant="ghost"
          className="w-full text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onRemove}
        >
          <Trash2 className="size-3.5" />
          Remove sound
        </Button>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Heard immediately in the monitor. Re-run the video stage to bake it into the export.
          {bed && ' Scoring the chapter again replaces this bed.'}
        </p>
      </div>
    </div>
  )
}

/** Properties pane: everything about the clip under the playhead. */
export function EditorInspector({
  panel,
  seriesSlug,
  chapterNumber,
  onNarrationSaved,
}: {
  panel: Panel | null
  seriesSlug: string
  chapterNumber: number
  onNarrationSaved: () => void
}) {
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)

  // The pane is reused across clips rather than remounted, so the draft has to
  // follow the selection — and follow a server-side narration change too.
  useEffect(() => setText(panel?.narration ?? ''), [panel?.id, panel?.narration])

  if (!panel) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-sm text-muted-foreground">
        No clip under the playhead.
      </div>
    )
  }

  const dirty = text !== (panel.narration ?? '')

  const save = async () => {
    setSaving(true)
    try {
      await getTrpc().narration.refreshPanel.mutate({
        seriesSlug,
        chapterNumber,
        panelIndex: panel.panelIndex,
        narration: text,
      })
      onNarrationSaved()
      toast.success(`Panel ${panel.panelIndex} narration updated`, {
        description: 'Re-run the video stage to hear it in the render.',
      })
    } catch (err) {
      reportError('Failed to save narration', err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex h-full flex-col overflow-y-auto custom-scrollbar rounded-lg border bg-card">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="text-sm font-medium">Panel {panel.panelIndex}</span>
        {panel.emotion && <Badge variant="secondary">{panel.emotion}</Badge>}
        <span className="ml-auto font-mono text-xs text-muted-foreground">
          {panel.durationSeconds ? `${panel.durationSeconds.toFixed(1)}s` : '—'}
        </span>
      </div>

      <div className="space-y-4 p-3">
        <Field label="Narration">
          <Textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder="(no narration)" />
          <Button size="sm" className="mt-2 w-full" onClick={save} disabled={!dirty || saving}>
            {saving && <Loader2 className="size-3.5 animate-spin" />}
            Save &amp; regenerate audio
          </Button>
        </Field>

        <Field label="Text-only panel">
          <label className="flex items-center gap-2 text-xs">
            <Checkbox
              checked={panel.textOnly}
              onCheckedChange={(checked) =>
                getTrpc()
                  .narration.setTextOnly.mutate({
                    seriesSlug,
                    chapterNumber,
                    panelIndex: panel.panelIndex,
                    textOnly: checked === true,
                  })
                  .then(
                    () => {
                      onNarrationSaved()
                      if (checked === true)
                        toast.success(`Panel ${panel.panelIndex} marked text-only`, {
                          description: 'Its line is cleared and it gets no clip. Re-run the video stage to drop it.',
                        })
                    },
                    (err) => reportError('Mark text-only', err),
                  )
              }
            />
            Only lettering, no clip
          </label>
        </Field>

        {panel.removeText !== 'off' && (
          <Field label="Text removal">
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={panel.keepText}
                onCheckedChange={(checked) =>
                  getTrpc()
                    .panels.setKeepText.mutate({ panelId: panel.id, keepText: checked === true })
                    .then(onNarrationSaved, (err) => reportError('Keep original text', err))
                }
              />
              Keep original text in this panel
            </label>
          </Field>
        )}

        <Field label="Scene">
          <p data-selectable className="text-xs leading-relaxed text-muted-foreground">
            {panel.scene ?? '—'}
          </p>
        </Field>

        <Field label="Dialogue">
          <p data-selectable className="text-xs leading-relaxed text-muted-foreground">
            {panel.characterDialogue ?? '—'}
          </p>
        </Field>

        <Field label="Cast in frame">
          <div className="flex flex-wrap gap-1">
            {panel.faces.length === 0 && <span className="text-xs text-muted-foreground">none detected</span>}
            {panel.faces.map((f) => (
              <Badge key={f.id} variant={f.name ? 'info' : 'outline'}>
                {f.name ?? f.best ?? 'unknown'}
              </Badge>
            ))}
          </div>
        </Field>
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="section-label mb-1.5">{label}</p>
      {children}
    </div>
  )
}

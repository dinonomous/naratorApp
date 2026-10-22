import { AudioLines, Clock, History, Play, RotateCw, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import { StagePane } from '@/components/chapter/StagePane'
import { formatTime } from '@/components/editor/EditorTimeline'
import { VoiceCard } from '@/components/voice/VoiceCard'
import { useClipPlayer, type ClipState } from '@/hooks/useClipPlayer'
import { useQuery } from '@/hooks/useQuery'
import { emotionLook } from '@/lib/emotions'
import { getTrpc } from '@/lib/trpc'
import { cn } from '@/lib/utils'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Lines = RouterOutputs['tts']['chapterLines']
type Line = Lines['lines'][number]

/**
 * The TTS stage's view: the series' narrator voice (editing it changes every chapter of the series),
 * which of this chapter's lines were voiced with older settings, and each line to listen to.
 */
export function TtsView({
  chapterId,
  seriesSlug,
  reloadKey,
  running,
  onRevoice,
  onClose,
}: {
  chapterId: number | undefined
  seriesSlug: string | undefined
  /** Changes when the TTS stage's status does, so the lines re-read after a voicing run. */
  reloadKey: string
  running: boolean
  onRevoice: () => void
  onClose: () => void
}) {
  const { data, loading, refetch } = useQuery<Lines | null>(
    chapterId === undefined ? null : () => getTrpc().tts.chapterLines.query({ chapterId }),
    [chapterId, reloadKey],
    null,
  )
  const player = useClipPlayer()
  const total = data?.lines.reduce((sum, l) => sum + (l.durationSeconds ?? 0), 0) ?? 0

  return (
    <StagePane
      stage="tts"
      onClose={onClose}
      toolbar={
        <Button size="sm" variant="secondary" onClick={onRevoice} disabled={running || !data?.lines.length}>
          <RotateCw />
          Re-voice chapter
        </Button>
      }
    >
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        {data && data.stale > 0 && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-brand/30 bg-brand/5 px-3 py-2.5 text-[13px]">
            <History className="size-4 shrink-0 text-brand" />
            <span>
              <span className="font-medium">
                {data.stale} of {data.voiced} lines
              </span>{' '}
              were voiced with older settings. Re-voicing updates the audio and the video.
            </span>
            <Button size="sm" className="ml-auto" onClick={onRevoice} disabled={running}>
              <RotateCw />
              Re-voice now
            </Button>
          </div>
        )}

        <VoiceCard seriesSlug={seriesSlug} onSaved={refetch} collapsible />

        <section className="space-y-2">
          <div className="flex items-center gap-3 px-1">
            <h3 className="text-[13px] font-semibold text-primary">Lines</h3>
            {!!data?.lines.length && (
              <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                {data.lines.length} lines
                {total > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <Clock className="size-3" />
                    <span className="font-mono tabular-nums">{formatTime(total)}</span>
                  </>
                )}
              </span>
            )}
          </div>
          {loading ? (
            <LoadingState shape="rows" count={6} />
          ) : !data?.lines.length ? (
            <EmptyState icon={AudioLines} title="Nothing to voice yet" description="Lines appear here once narration has run." />
          ) : (
            <ol className="space-y-0.5">
              {data.lines.map((line) => (
                <LineRow
                  key={line.panelId}
                  line={line}
                  // When every line is old the banner says so; marking all of them too is noise.
                  markStale={line.stale && data.stale < data.voiced}
                  state={player.stateOf(String(line.panelId))}
                  onToggle={() => line.audioUrl && player.toggle(String(line.panelId), line.audioUrl)}
                />
              ))}
            </ol>
          )}
        </section>
      </div>
    </StagePane>
  )
}

function LineRow({ line, markStale, state, onToggle }: { line: Line; markStale: boolean; state: ClipState; onToggle: () => void }) {
  const { color, icon: Icon } = emotionLook(line.emotion)
  const active = state !== 'idle'
  return (
    <li className={cn('flex items-start gap-3 rounded-lg px-2 py-2 transition-colors', active ? 'bg-fill' : 'hover:bg-fill/60')}>
      <Button
        size="icon"
        variant={active ? 'default' : 'secondary'}
        className="mt-0.5 size-8 shrink-0"
        disabled={!line.audioUrl}
        onClick={onToggle}
        aria-label={active ? `Stop panel ${line.panelIndex}` : `Play panel ${line.panelIndex}`}
      >
        {active ? <Square className="size-3 fill-current" /> : <Play className="size-3.5 fill-current" />}
      </Button>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex h-5 items-center gap-2.5 text-[11px] text-muted-foreground">
          <span className="order-tag">{line.panelIndex}</span>
          <span className="flex items-center gap-1.5 capitalize" title={`${line.emotion}, intensity ${line.intensity.toFixed(1)}`}>
            <Icon className="size-3" style={{ color }} />
            {line.emotion}
            <span className="h-1 w-8 overflow-hidden rounded-full bg-fill-hover" aria-hidden="true">
              <span className="block h-full rounded-full" style={{ width: `${line.intensity * 100}%`, backgroundColor: color }} />
            </span>
          </span>
          {markStale && (
            <span className="flex items-center gap-1 text-brand" title="Voiced with older voice settings">
              <History className="size-3" />
              old voice
            </span>
          )}
          {line.durationSeconds !== null && <span className="ml-auto font-mono tabular-nums">{line.durationSeconds.toFixed(1)}s</span>}
        </div>
        <p className="font-serif text-[14px] leading-[1.55] text-foreground">{line.text}</p>
      </div>
    </li>
  )
}

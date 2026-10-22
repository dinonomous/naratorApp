import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Feather, Loader2, Play } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { scrollToCenter, useCenteredItem } from '@/hooks/useCenteredItem'
import { getTrpc } from '@/lib/trpc'
import { cn } from '@/lib/utils'
import { StagePane } from './StagePane'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Panel = RouterOutputs['panels']['listForChapter'][number]

/** A mood, not a status: a neutral chip with a coloured dot, never an alarm-red badge. */
const EMOTION_DOT: Record<string, string> = {
  tension: 'bg-[#d2472a]',
  hype: 'bg-[#e0a548]',
  sadness: 'bg-[#6f8fd8]',
  humor: 'bg-[#c68be0]',
  warmth: 'bg-[#e39a6b]',
  neutral: 'bg-[#a29e96]',
}

/**
 * Narration's view, read like synced lyrics: the chapter's narration on the
 * right, one paragraph per panel, and the line at the middle is the lit one.
 * The frames on the left follow it — the framed crop the video shows, or the
 * whole panel where no frame is drawn. Only the text drives, so the two
 * scrollers can't chase each other.
 *
 * Plain type rather than caption boxes, by the user's call: read as one
 * continuous script, a box per line was sixty boxes of chrome.
 *
 * Lines and frames are memoised, so a step of the scroll re-renders the two
 * whose lit state changed, not the whole chapter.
 */
export function NarrationView({
  chapterId,
  seriesSlug,
  chapterNumber,
  summary,
  panels,
  onNarrationSaved,
  onClose,
}: {
  chapterId: number | undefined
  seriesSlug: string
  chapterNumber: number
  summary: string | null | undefined
  panels: Panel[]
  onNarrationSaved: () => void | Promise<void>
  onClose: () => void
}) {
  const textRef = useRef<HTMLDivElement>(null)
  const framesRef = useRef<HTMLDivElement>(null)
  const centered = useCenteredItem(textRef, '[data-line]', panels)
  const activeId = centered ?? String(panels[0]?.id ?? '')

  // The page re-creates this callback on every render; a ref keeps the memoised
  // lines from re-rendering for it.
  const onSavedRef = useRef(onNarrationSaved)
  onSavedRef.current = onNarrationSaved
  const onSaved = useCallback(() => onSavedRef.current(), [])
  const focusLine = useCallback((id: number) => scrollToCenter(textRef.current, id), [])

  useEffect(() => {
    if (activeId) scrollToCenter(framesRef.current, activeId)
  }, [activeId])

  return (
    <StagePane stage="narration" onClose={onClose}>
      {panels.every((p) => !p.narration) ? (
        <EmptyState
          icon={Feather}
          title="No narration yet"
          description="Narration is written after Vision reads the panels."
          className="m-3 flex-1"
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Padded by 40vh at both ends so the first and last items can reach the middle. */}
          <div ref={framesRef} className="custom-scrollbar w-[36%] shrink-0 space-y-3 overflow-y-auto border-r bg-muted/20 px-5 py-[40vh]">
            {panels.map((p) => (
              <Frame key={p.id} panel={p} active={String(p.id) === activeId} onPick={focusLine} />
            ))}
          </div>

          <div ref={textRef} className="custom-scrollbar min-w-0 flex-1 overflow-y-auto px-10">
            <div className="mx-auto max-w-2xl">
              <div className="flex min-h-[40vh] flex-col justify-end pb-10 pt-8">
                <NameQuestions chapterId={chapterId} onSaved={onSaved} />
                {summary && (
                  <>
                    <h3 className="section-label mb-2">Summary</h3>
                    <p className="text-[14px] leading-relaxed text-muted-foreground" data-selectable>
                      {summary}
                    </p>
                  </>
                )}
              </div>
              <div className="space-y-8 pb-[45vh]">
                {panels.map((p) => (
                  <NarrationLine
                    key={p.id}
                    panel={p}
                    active={String(p.id) === activeId}
                    seriesSlug={seriesSlug}
                    chapterNumber={chapterNumber}
                    onFocusLine={focusLine}
                    onSaved={onSaved}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </StagePane>
  )
}

const Frame = memo(function Frame({ panel, active, onPick }: { panel: Panel; active: boolean; onPick: (id: number) => void }) {
  return (
    <button
      type="button"
      data-id={panel.id}
      onClick={() => onPick(panel.id)}
      className={cn(
        'relative block w-full overflow-hidden rounded-lg outline-none transition-[opacity,transform,box-shadow] duration-300 ease-out focus-visible:ring-2 focus-visible:ring-ring/60',
        active ? 'shadow-lg' : 'scale-[0.97] opacity-30 hover:opacity-60',
      )}
      aria-label={`Panel ${panel.panelIndex}`}
    >
      <img
        src={panel.framedImageUrl ?? undefined}
        alt=""
        width={panel.framedWidth}
        height={panel.framedHeight}
        loading="lazy"
        decoding="async"
        className="block h-auto w-full"
      />
      <span className="order-tag absolute left-2 top-2">{panel.panelIndex}</span>
    </button>
  )
})

const NarrationLine = memo(function NarrationLine({
  panel,
  active,
  seriesSlug,
  chapterNumber,
  onFocusLine,
  onSaved,
}: {
  panel: Panel
  active: boolean
  seriesSlug: string
  chapterNumber: number
  onFocusLine: (id: number) => void
  onSaved: () => void | Promise<void>
}) {
  const [narration, setNarration] = useState(panel.narration ?? '')
  const [saving, setSaving] = useState(false)
  const [showAudio, setShowAudio] = useState(false)

  // Lines stay mounted (keyed by id) across refetches, so a narration changed
  // server-side for any other reason (the pipeline re-running narration while
  // this is open) syncs in rather than leaving stale text.
  useEffect(() => {
    setNarration(panel.narration ?? '')
  }, [panel.narration])

  const dirty = narration !== (panel.narration ?? '')
  const lit = active || dirty

  const save = async () => {
    setSaving(true)
    try {
      await getTrpc().narration.refreshPanel.mutate({
        seriesSlug,
        chapterNumber,
        panelIndex: panel.panelIndex,
        narration,
      })
      await onSaved()
      toast.success(`Panel ${panel.panelIndex} narration updated`, {
        description: 'Manual edits reset that panel’s pacing to defaults. Re-run the video stage to hear this change in the final render.',
      })
    } catch (err) {
      toast.error('Failed to save narration', { description: String(err) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div data-line data-id={panel.id} className="group/line">
      <div
        className={cn(
          'mb-1 flex h-7 items-center gap-2.5 text-[11px] text-muted-foreground transition-opacity duration-300',
          !lit && 'opacity-40',
        )}
      >
        <span className="order-tag">{panel.panelIndex}</span>
        {/* The rest of the row only for the lit line: sixty rows of chips is noise. */}
        <span
          className={cn(
            'flex items-center gap-2.5 transition-opacity duration-300',
            !lit && 'pointer-events-none opacity-0 group-hover/line:pointer-events-auto group-hover/line:opacity-100',
          )}
        >
          {panel.emotion && (
            <span className="flex items-center gap-1.5">
              <span className={cn('size-1.5 rounded-full', EMOTION_DOT[panel.emotion] ?? EMOTION_DOT.neutral)} />
              {panel.emotion}
            </span>
          )}
          {panel.audioUrl && !showAudio && (
            <Button size="sm" variant="ghost" className="h-6" onClick={() => setShowAudio(true)} title="Play this panel's narration">
              <Play /> Listen
            </Button>
          )}
        </span>
        {dirty && (
          <Button size="sm" className="ml-auto animate-in fade-in" onClick={save} disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save &amp; re-voice
          </Button>
        )}
      </div>
      {/* Reads as a line of the script until you click into it. */}
      <textarea
        value={narration}
        onChange={(e) => setNarration(e.target.value)}
        onFocus={() => onFocusLine(panel.id)}
        rows={1}
        placeholder="No narration for this panel"
        aria-label={`Narration for panel ${panel.panelIndex}`}
        className={cn(
          '-mx-3 block w-[calc(100%+1.5rem)] resize-none rounded-lg bg-transparent px-3 py-1.5 font-sans text-[22px] font-semibold leading-[1.4] tracking-[-0.01em] outline-none field-sizing-content',
          'transition-[color,background-color] duration-300 placeholder:text-[14px] placeholder:font-normal placeholder:text-faint',
          'hover:bg-fill/40 focus:bg-fill/60',
          lit ? 'text-foreground' : 'text-foreground/25 hover:text-foreground/50',
        )}
        data-selectable
      />
      {showAudio && panel.audioUrl && <audio src={panel.audioUrl} controls autoPlay className="mt-2 h-8 w-full" />}
    </div>
  )
})

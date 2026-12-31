import { memo, useCallback, useEffect, useRef } from 'react'
import { Eye } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'
import { scrollToCenter, useCenteredItem } from '@/hooks/useCenteredItem'
import { cn } from '@/lib/utils'
import { StagePane } from '../StagePane'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Panel = RouterOutputs['panels']['listForChapter'][number]

/**
 * Vision's view, synced like narration: the panel frames on the left, the facts
 * Vision wrote for each panel on the right. The line at the middle is the lit
 * one and the frames follow it; clicking a frame brings its facts to the middle.
 */
export function VisionView({ panels, onClose }: { panels: Panel[]; onClose: () => void }) {
  const textRef = useRef<HTMLDivElement>(null)
  const framesRef = useRef<HTMLDivElement>(null)
  const centered = useCenteredItem(textRef, '[data-line]')
  const activeId = centered ?? String(panels[0]?.id ?? '')
  const focusLine = useCallback((id: number) => scrollToCenter(textRef.current, id), [])

  useEffect(() => {
    if (activeId) scrollToCenter(framesRef.current, activeId)
  }, [activeId])

  const hasVision = panels.some(
    (p) => p.scene !== null || p.continuity !== null || p.environment !== null || p.characterDialogue !== null || p.extractionFailed,
  )

  return (
    <StagePane stage="vision" onClose={onClose}>
      {!hasVision ? (
        <EmptyState
          icon={Eye}
          title="No vision yet"
          description="Vision writes what happens in each panel after Cast ID reads the faces."
          className="m-3 flex-1"
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Padded by 40vh at both ends so the first and last panels can reach the middle. */}
          <div ref={framesRef} className="custom-scrollbar w-[36%] shrink-0 space-y-3 overflow-y-auto border-r bg-muted/20 px-5 py-[40vh]">
            {panels.map((p) => (
              <Frame key={p.id} panel={p} active={String(p.id) === activeId} onPick={focusLine} />
            ))}
          </div>

          <div ref={textRef} className="custom-scrollbar min-w-0 flex-1 overflow-y-auto px-10">
            <div className="mx-auto max-w-2xl">
              <div className="space-y-8 pb-[45vh] pt-[40vh]">
                {panels.map((p) => (
                  <VisionLine key={p.id} panel={p} active={String(p.id) === activeId} />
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
      <img src={panel.imageUrl} alt="" loading="lazy" decoding="async" className="block h-auto w-full" />
      <span className="order-tag absolute left-2 top-2">{panel.panelIndex}</span>
    </button>
  )
})

const VisionLine = memo(function VisionLine({ panel, active }: { panel: Panel; active: boolean }) {
  const lit = active
  const skipped = panel.isMeaningful === false
  const failed = panel.extractionFailed
  return (
    <div data-line data-id={panel.id} className="group/line">
      <div
        className={cn(
          'mb-1 flex min-h-7 flex-wrap items-center gap-2.5 text-[11px] text-muted-foreground transition-opacity duration-300',
          !lit && 'opacity-50',
        )}
      >
        <span className="order-tag">{panel.panelIndex}</span>
        {panel.visionModel && <span className="font-mono text-[10px]">{panel.visionModel}</span>}
        {panel.textOnly && (
          <span className="rounded-full border px-1.5 py-px text-[10px]" title="Only lettering: read by local OCR, not the vision model">
            Text only
          </span>
        )}
        {failed && <span className="rounded-full bg-destructive/10 px-1.5 py-px text-[10px] text-destructive">Extraction failed</span>}
        {!failed && skipped && (
          <span className="rounded-full bg-warning/10 px-1.5 py-px text-[10px] text-warning">Skipped as non-meaningful</span>
        )}
      </div>
      {(failed || skipped) && panel.skipReason && (
        <p className="mb-1.5 text-[12px] text-muted-foreground" data-selectable>
          {panel.skipReason}
        </p>
      )}
      <div
        className={cn(
          'space-y-3 rounded-lg px-3 py-2.5 transition-[background-color,opacity] duration-300 hover:bg-fill/40',
          lit ? 'bg-fill/30 opacity-100' : 'opacity-55 hover:opacity-80',
        )}
      >
        <VisionField label="Dialogue" value={panel.characterDialogue} />
        <VisionField label="Scene" value={panel.scene} />
        <VisionField label="Continuity" value={panel.continuity} />
        <VisionField label="Environment" value={panel.environment} />
      </div>
    </div>
  )
})

function VisionField({ label, value }: { label: string; value: string | null }) {
  const text = (value ?? '').trim()
  return (
    <div>
      <div className="section-label mb-0.5">{label}</div>
      {text ? (
        <p className="whitespace-pre-wrap break-words font-serif text-[15px] leading-[1.55] text-foreground" data-selectable>
          {text}
        </p>
      ) : (
        <p className="text-[12px] text-faint">—</p>
      )}
    </div>
  )
}

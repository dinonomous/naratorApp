import { useMemo, useState } from 'react'
import { Check, SquareDashed } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import type { Box } from '~/features/labelling/speakers'
import type { PanelLabels } from './LabellingContext'
import { useDrawBox } from './useDrawBox'

type Where = { seriesSlug: string; chapterNumber: number; panelIndex: number; panelId: number; panelWidth: number; panelHeight: number }

/**
 * Free text the facebubble model should find (plan 29): the lettering outside bubbles, sound effects, signs. The
 * editor starts from what the detector found (dashed), or from the saved check (solid). Click a box to drop it, draw
 * the ones it missed, say whether the panel is only lettering, Confirm. Confirm saves the FULL set: a checked panel
 * says "this is all the text here", which additions alone cannot.
 *
 * The text-only box is a training label. When it disagrees with the app's own verdict (castId's rule, or the
 * editor inspector), Confirm corrects that too through narration.setTextOnly, so the chapter uses it at once.
 */
export function useTextEditor(
  where: Where,
  labels: PanelLabels | undefined,
  appTextOnly: boolean,
  open: boolean,
  onSaved: () => Promise<void>,
) {
  const review = labels?.textReview ?? null
  const source = useMemo(() => review?.boxes ?? labels?.detectedText ?? [], [review, labels?.detectedText])
  const [edited, setEdited] = useState<Box[] | null>(null) // null = untouched, showing `source`
  const [textOnlyEdit, setTextOnlyEdit] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)

  const boxes = edited ?? source
  const textOnly = textOnlyEdit ?? review?.textOnly ?? appTextOnly
  const dirty = edited !== null || textOnlyEdit !== null
  const checked = review !== null && !dirty

  const draw = useDrawBox<'text'>(where.panelWidth, where.panelHeight, (box) => setEdited([...boxes, box]))

  const confirm = async () => {
    setSaving(true)
    try {
      const trpc = getTrpc()
      const { reviewedPanels } = await trpc.labelling.saveText.mutate({ panelId: where.panelId, textOnly, boxes })
      toast.success(`Text checked · ${reviewedPanels} panel${reviewedPanels === 1 ? '' : 's'} so far`)
      setEdited(null)
      setTextOnlyEdit(null)
      if (textOnly !== appTextOnly) {
        try {
          await trpc.narration.setTextOnly.mutate({
            seriesSlug: where.seriesSlug,
            chapterNumber: where.chapterNumber,
            panelIndex: where.panelIndex,
            textOnly,
          })
        } catch (err) {
          reportError("Label saved, but the panel's text-only setting was not changed", err)
        }
      }
      await onSaved()
    } catch (err) {
      reportError('Saving text labels', err)
    } finally {
      setSaving(false)
    }
  }

  if (!open) return { overlay: null, footer: null, checked }

  const { panelWidth: w, panelHeight: h } = where
  const overlay = (
    <>
      {w > 0 && h > 0 && (
        <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
          {boxes.map((b, i) => (
            <rect
              key={`${i}:${b.x1},${b.y1}`}
              x={b.x1}
              y={b.y1}
              width={b.x2 - b.x1}
              height={b.y2 - b.y1}
              vectorEffect="non-scaling-stroke"
              strokeDasharray={checked ? undefined : '6 5'}
              className="pointer-events-auto cursor-pointer fill-transparent stroke-warning stroke-2 hover:fill-warning/20"
              onClick={(e) => {
                e.stopPropagation()
                setEdited(boxes.filter((_, j) => j !== i))
              }}
            >
              <title>Free text · click to remove (not text, or the box is wrong)</title>
            </rect>
          ))}
        </svg>
      )}
      {draw.layer('border-warning')}
    </>
  )

  const footer = (
    <div className="flex flex-wrap items-center gap-1.5 border-t p-2">
      <span className="text-[12px] text-muted-foreground">
        {draw.armed
          ? 'Drag a box around the text.'
          : checked
            ? `Checked · ${boxes.length} text box${boxes.length === 1 ? '' : 'es'}.`
            : 'Click a box that is not text to drop it; draw any text it missed.'}
      </span>
      <Button
        size="sm"
        variant={draw.armed ? 'default' : 'secondary'}
        onClick={() => draw.arm(draw.armed ? null : 'text')}
        title="Draw free text the detector missed: sound effects, signs, lettering outside bubbles"
      >
        <SquareDashed /> Text
      </Button>
      <label
        className="flex items-center gap-1.5 text-[12px]"
        title="The panel is only lettering: no art worth showing (a lone bubble, a caption card)"
      >
        <Checkbox checked={textOnly} onCheckedChange={(v) => setTextOnlyEdit(v === true)} />
        Text only
      </label>
      {!checked && (
        <Button size="sm" className="ml-auto" disabled={saving} onClick={confirm}>
          <Check /> Confirm {boxes.length}
        </Button>
      )}
    </div>
  )

  return { overlay, footer, checked }
}

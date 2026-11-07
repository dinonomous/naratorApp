import { useMemo, useRef, useState } from 'react'
import { Check, SquareDashed, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import { guess, resolveLabels, type Box, type Speaker, type StoredLabel } from '~/features/labelling/speakers'
import { SpeakerOverlay, describe } from './SpeakerOverlay'
import { useDrawBox } from './useDrawBox'

type Tagged = Box & { id: number }
export type LabelPanel = { id: number; panelWidth: number; panelHeight: number; bubbles: Tagged[]; faces: Tagged[] }

/**
 * Speaker labels (docs/training/speaker-assignment.md): who speaks each bubble. A bubble's answer is, in order, what
 * was just clicked here, else the saved label, else a nearest-face guess. Nothing is stored until Confirm, which
 * saves the whole panel, guesses included: one click when the guesses are right, which is most panels.
 *
 * Boxes a person draws where the detector found nothing (a missed bubble, a speaker whose head is turned away) exist
 * only as label geometry (ids below zero, never a panel_bubbles / panel_faces row), so framing, cleaning and castId
 * are untouched. Returns the pieces the card places: `overlay` over the picture, `footer` under it.
 */
export function useSpeakerEditor(panel: LabelPanel, labels: StoredLabel[], open: boolean, onSaved: () => Promise<void>) {
  const [activeBubbleId, setActiveBubbleId] = useState<number | null>(null)
  const [edits, setEdits] = useState<Map<number, Speaker>>(new Map())
  const [saving, setSaving] = useState(false)
  const [newBubbles, setNewBubbles] = useState<Tagged[]>([])
  const [newFaces, setNewFaces] = useState<Tagged[]>([])
  const [removed, setRemoved] = useState<Set<number>>(new Set()) // drawn bubbles deleted here, dropped on Confirm
  const nextId = useRef(-1000) // far below resolveLabels' -1, -2, ... so the two never collide

  const resolved = useMemo(() => resolveLabels(labels, panel.bubbles, panel.faces), [labels, panel.bubbles, panel.faces])
  const saved = resolved.saved
  const drawnFaces = useMemo(() => [...resolved.drawnFaces, ...newFaces], [resolved.drawnFaces, newFaces])
  const faces = useMemo(() => [...panel.faces, ...drawnFaces], [panel.faces, drawnFaces])
  const bubbles = useMemo(
    () => [...panel.bubbles, ...resolved.drawnBubbles, ...newBubbles].filter((b) => !removed.has(b.id)),
    [panel.bubbles, resolved.drawnBubbles, newBubbles, removed],
  )
  const answers = useMemo(
    () => new Map(bubbles.map((b) => [b.id, edits.get(b.id) ?? saved.get(b.id) ?? guess(b, faces)])),
    [bubbles, faces, edits, saved],
  )
  const confirmed = useMemo(
    () => new Set(bubbles.filter((b) => same(saved.get(b.id), answers.get(b.id))).map((b) => b.id)),
    [bubbles, saved, answers],
  )
  const allConfirmed = bubbles.length > 0 && confirmed.size === bubbles.length && removed.size === 0
  const active = activeBubbleId === null ? undefined : answers.get(activeBubbleId)

  /** Sets the picked bubble's speaker, keeping whether it is a thought (narration never is). */
  const answer = (to: Pick<Speaker, 'kind' | 'faceId'>, bubbleId = activeBubbleId) => {
    if (bubbleId === null) return
    const thought = to.kind !== 'narration' && (answers.get(bubbleId)?.thought ?? false)
    setEdits((m) => new Map(m).set(bubbleId, { ...to, thought }))
    setActiveBubbleId(null)
  }

  const draw = useDrawBox<'face' | 'bubble'>(panel.panelWidth, panel.panelHeight, (box, kind) => {
    const made = { id: nextId.current--, ...box }
    if (kind === 'bubble') {
      setNewBubbles((l) => [...l, made])
      setActiveBubbleId(made.id) // next: who says it
    } else {
      setNewFaces((l) => [...l, made])
      answer({ kind: 'face', faceId: made.id }) // drawn for the picked bubble, when there is one
    }
  })

  const toggleThought = () => {
    if (activeBubbleId === null || !active || active.kind === 'narration') return
    setEdits((m) => new Map(m).set(activeBubbleId, { ...active, thought: !active.thought }))
  }

  const removeDrawnBubble = () => {
    if (activeBubbleId === null || activeBubbleId >= 0) return
    setRemoved((r) => new Set(r).add(activeBubbleId))
    setActiveBubbleId(null)
  }

  const confirm = async () => {
    setSaving(true)
    try {
      const box = ({ x1, y1, x2, y2 }: Box) => ({ x1, y1, x2, y2 })
      const { labelledPanels } = await getTrpc().labelling.saveSpeakers.mutate({
        panelId: panel.id,
        labels: bubbles.map((b) => {
          const a = answers.get(b.id)!
          const f = a.kind === 'face' ? faces.find((x) => x.id === a.faceId) : undefined
          // a face that has since disappeared cannot be the answer: say so as off-panel rather than save a dangling link
          return f
            ? { bubble: box(b), speaker: 'face' as const, face: box(f), thought: a.thought }
            : { bubble: box(b), speaker: a.kind === 'face' ? ('offscreen' as const) : a.kind, face: null, thought: a.thought }
        }),
      })
      toast.success(`Speakers saved · ${labelledPanels} panel${labelledPanels === 1 ? '' : 's'} labelled`)
      // the drawn boxes come back from the saved labels on the refetch below
      setEdits(new Map())
      setNewBubbles([])
      setNewFaces([])
      setRemoved(new Set())
      setActiveBubbleId(null)
      await onSaved()
    } catch (err) {
      reportError('Saving speakers', err)
    } finally {
      setSaving(false)
    }
  }

  /** The card's face boxes are clickable too: with a bubble picked, a face click answers "who says this?". */
  const takeFaceClick = (faceId: number): boolean => {
    if (!open || activeBubbleId === null) return false
    answer({ kind: 'face', faceId })
    return true
  }

  if (!open)
    return { overlay: null, footer: null, takeFaceClick, allConfirmed, confirmedCount: confirmed.size, bubbleCount: bubbles.length }

  const overlay = (
    <>
      <SpeakerOverlay
        bubbles={bubbles}
        faces={faces}
        drawnFaces={drawnFaces}
        onPickFace={(id) => answer({ kind: 'face', faceId: id })}
        answers={answers}
        confirmed={confirmed}
        activeBubbleId={activeBubbleId}
        panelWidth={panel.panelWidth}
        panelHeight={panel.panelHeight}
        onPickBubble={(id) => setActiveBubbleId((cur) => (cur === id ? null : id))}
      />
      {bubbles
        .filter((b) => answers.get(b.id)?.thought)
        .map((b) => (
          <span
            key={b.id}
            className="pointer-events-none absolute rounded bg-brand px-1 py-px text-[10px] font-medium leading-tight text-brand-foreground"
            style={{ left: `${(b.x1 / panel.panelWidth) * 100}%`, top: `${(b.y1 / panel.panelHeight) * 100}%` }}
          >
            thought
          </span>
        ))}
      {draw.layer(draw.armed === 'face' ? 'border-[#3fbf7f]' : 'border-brand')}
    </>
  )

  const footer = (
    <div className="flex flex-wrap items-center gap-1.5 border-t p-2">
      {draw.armed ? (
        <span className="text-[12px] text-muted-foreground">
          Drag a box around the {draw.armed === 'face' ? "speaker's head" : 'bubble'}.
        </span>
      ) : activeBubbleId === null ? (
        <span className="text-[12px] text-muted-foreground">
          {bubbles.length === 0
            ? 'No bubble found here. Draw one if the detector missed it.'
            : allConfirmed
              ? 'Speakers confirmed. Click a bubble to change one.'
              : 'Dashed = a guess. Click a bubble, then the face that says it.'}
        </span>
      ) : (
        <>
          <span className="text-[12px] text-muted-foreground">{describe(active)}. Click a face, or:</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => answer({ kind: 'offscreen', faceId: null })}
            title="The speaker is outside this panel"
          >
            Off-panel
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => answer({ kind: 'narration', faceId: null })}
            title="Nobody in the story says it: a caption or a system window"
          >
            Narration
          </Button>
          {active && active.kind !== 'narration' && (
            <Button
              size="sm"
              variant={active.thought ? 'default' : 'secondary'}
              onClick={toggleThought}
              title="An inner thought, not said aloud. It still belongs to a character"
            >
              Thought
            </Button>
          )}
          {activeBubbleId < 0 && (
            <Button size="sm" variant="ghost" onClick={removeDrawnBubble} title="Remove this bubble you drew">
              <Trash2 /> Remove
            </Button>
          )}
        </>
      )}
      <Button
        size="sm"
        variant={draw.armed === 'face' ? 'default' : 'secondary'}
        onClick={() => draw.arm(draw.armed === 'face' ? null : 'face')}
        title="Draw the speaker's head when it was not detected: turned away, cropped, or simply missed"
      >
        <SquareDashed /> Face
      </Button>
      <Button
        size="sm"
        variant={draw.armed === 'bubble' ? 'default' : 'secondary'}
        onClick={() => {
          setActiveBubbleId(null)
          draw.arm(draw.armed === 'bubble' ? null : 'bubble')
        }}
        title="Draw a bubble the detector missed"
      >
        <SquareDashed /> Bubble
      </Button>
      {!allConfirmed && (bubbles.length > 0 || removed.size > 0) && (
        <Button size="sm" className="ml-auto" disabled={saving} onClick={confirm}>
          <Check /> Confirm {bubbles.length}
        </Button>
      )}
    </div>
  )

  return { overlay, footer, takeFaceClick, allConfirmed, confirmedCount: confirmed.size, bubbleCount: bubbles.length }
}

const same = (a: Speaker | undefined, b: Speaker | undefined) =>
  Boolean(a && b) && a!.kind === b!.kind && a!.faceId === b!.faceId && a!.thought === b!.thought

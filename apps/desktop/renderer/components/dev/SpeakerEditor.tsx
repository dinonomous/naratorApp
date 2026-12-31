import { useMemo, useRef, useState } from 'react'
import { SquareDashed, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import { guess, iou, resolveLabels, type Box, type Speaker, type StoredLabel } from '~/features/labelling/speakers'
import {
  suggestedAnswer,
  visionLineChanges,
  type VisionLineSuggestion,
  type VisionPanelSuggestion,
} from '~/features/labelling/visionSuggestions'
import { SpeakerOverlay, describe, describeVisionLine } from './SpeakerOverlay'
import { useDrawBox } from './useDrawBox'

type Tagged = Box & { id: number }
export type LabelPanel = { id: number; panelWidth: number; panelHeight: number; bubbles: Tagged[]; faces: Tagged[] }

/**
 * Speaker labels (docs/training/speaker-assignment.md): who speaks each bubble. A bubble's answer is, in order, what
 * was just clicked here, else the saved label, else — in the dev-only Vision check — the stored Vision line's
 * suggestion, else a nearest-face guess. Nothing is stored until Confirm, which saves the whole panel, guesses
 * included: one click when the guesses are right, which is most panels. In Vision check a correction also rewrites
 * the matching speaker prefix in the panel's stored `vision_results.character_dialogue`.
 *
 * Boxes a person draws where the detector found nothing (a missed bubble, a speaker whose head is turned away) exist
 * only as label geometry (ids below zero, never a panel_bubbles / panel_faces row), so framing, cleaning and castId
 * are untouched. Returns the pieces the card places: `overlay` over the picture, `controls` in the combined footer,
 * and `confirm` for the card's one Confirm button.
 */
export function useSpeakerEditor(
  panel: LabelPanel,
  labels: StoredLabel[],
  open: boolean,
  options: {
    vision?: VisionPanelSuggestion | null
    visionCheck?: boolean
    characters?: { name: string; panelIndexes: number[] }[]
    onPickDrawnFace?: (face: { id: number; box: Box }, point: { x: number; y: number }) => void
    rotationTurns?: number
  } = {},
) {
  const [activeBubbleId, setActiveBubbleId] = useState<number | null>(null)
  const [edits, setEdits] = useState<Map<number, Speaker>>(new Map())
  const [newBubbles, setNewBubbles] = useState<Tagged[]>([])
  const [newFaces, setNewFaces] = useState<Tagged[]>([])
  const [removed, setRemoved] = useState<Set<number>>(new Set()) // drawn bubbles deleted here, dropped on Confirm
  const [offscreenNames, setOffscreenNames] = useState<Map<number, string>>(new Map())
  const nextId = useRef(-1000) // far below resolveLabels' -1, -2, ... so the two never collide

  const vision = options.vision ?? null
  const visionCheck = Boolean(options.visionCheck)
  const checking = Boolean(visionCheck && vision?.aligned)

  const resolved = useMemo(() => resolveLabels(labels, panel.bubbles, panel.faces), [labels, panel.bubbles, panel.faces])
  const saved = resolved.saved
  const extraNewFaces = useMemo(() => newFaces.filter((f) => !panel.faces.some((pf) => iou(f, pf) >= 0.5)), [newFaces, panel.faces])
  const drawnFaces = useMemo(() => [...resolved.drawnFaces, ...extraNewFaces], [resolved.drawnFaces, extraNewFaces])
  const faces = useMemo(() => [...panel.faces, ...drawnFaces], [panel.faces, drawnFaces])
  const bubbles = useMemo(
    () => [...panel.bubbles, ...resolved.drawnBubbles, ...newBubbles].filter((b) => !removed.has(b.id)),
    [panel.bubbles, resolved.drawnBubbles, newBubbles, removed],
  )
  const visionLines = useMemo(() => {
    if (!checking || !vision) return new Map<number, VisionLineSuggestion>()
    return new Map(vision.lines.filter((l) => l.bubbleId !== undefined).map((l) => [l.bubbleId!, l]))
  }, [checking, vision])
  const visionAnswers = useMemo(() => {
    const out = new Map<number, Speaker>()
    if (!checking) return out
    for (const [bubbleId, line] of visionLines) {
      const answer = suggestedAnswer(line)
      out.set(
        bubbleId,
        answer.kind === 'face' && answer.faceId !== null && !faces.some((f) => f.id === answer.faceId)
          ? { kind: 'offscreen', faceId: null, thought: answer.thought }
          : answer,
      )
    }
    return out
  }, [checking, visionLines, faces])
  const answers = useMemo(
    () =>
      new Map(
        bubbles.map((b) => {
          const edit = edits.get(b.id)
          if (edit) {
            if (edit.kind === 'face' && edit.faceId !== null && !faces.some((f) => f.id === edit.faceId)) {
              const old = newFaces.find((f) => f.id === edit.faceId)
              const match = old && panel.faces.find((pf) => iou(old, pf) >= 0.5)
              if (match) return [b.id, { kind: 'face' as const, faceId: match.id, thought: edit.thought }]
            }
            return [b.id, edit]
          }
          return [b.id, saved.get(b.id) ?? visionAnswers.get(b.id) ?? guess(b, faces)]
        }),
      ),
    [bubbles, faces, edits, saved, visionAnswers, newFaces, panel.faces],
  )
  const confirmed = useMemo(() => {
    const out = new Set<number>()
    for (const b of bubbles) {
      const save = saved.get(b.id)
      if (!same(save, answers.get(b.id))) continue
      if (checking) {
        const line = visionLines.get(b.id)
        if (line) {
          if (!same(save, visionAnswers.get(b.id))) continue
          const override = offscreenNames.get(b.id)
          if (override && (override !== line.speakerName || (answers.get(b.id)?.thought ?? false) !== line.thought)) continue
        }
      }
      out.add(b.id)
    }
    return out
  }, [bubbles, saved, answers, checking, visionLines, visionAnswers, offscreenNames])
  const otherCharacters = useMemo(() => {
    const local = new Set((vision?.faceLabels ?? []).map((f) => f.label.toLowerCase()))
    return (options.characters ?? []).filter((c) => !local.has(c.name.toLowerCase()))
  }, [options.characters, vision])
  const allConfirmed = bubbles.length > 0 && confirmed.size === bubbles.length && removed.size === 0
  const active = activeBubbleId === null ? undefined : answers.get(activeBubbleId)
  const activeVisionLine = activeBubbleId === null ? undefined : visionLines.get(activeBubbleId)
  const activeCharacter = (() => {
    if (activeBubbleId === null || !active) return undefined
    const name =
      offscreenNames.get(activeBubbleId) ??
      (active.kind === 'offscreen'
        ? (activeVisionLine?.borrowed?.name ??
          (activeVisionLine?.kind === 'unresolved' ? (activeVisionLine.speakerName ?? undefined) : undefined))
        : undefined)
    if (!name) return undefined
    return otherCharacters.find((c) => c.name.toLowerCase() === name.toLowerCase())?.name
  })()

  /** Sets the picked bubble's speaker, keeping whether it is a thought (narration never is). */
  const answer = (to: Pick<Speaker, 'kind' | 'faceId'>, bubbleId = activeBubbleId) => {
    if (bubbleId === null) return
    const thought = to.kind !== 'narration' && (answers.get(bubbleId)?.thought ?? false)
    setEdits((m) => new Map(m).set(bubbleId, { ...to, thought }))
    setOffscreenNames((m) => {
      if (!m.has(bubbleId)) return m
      const next = new Map(m)
      next.delete(bubbleId)
      return next
    })
    setActiveBubbleId(null)
  }

  /** Assigns an off-panel bubble to a character seen in another panel, without closing the bubble's editor. */
  const chooseOffscreenCharacter = (name: string) => {
    if (activeBubbleId === null) return
    const thought = active?.kind === 'narration' ? false : (active?.thought ?? false)
    setEdits((m) => new Map(m).set(activeBubbleId, { kind: 'offscreen', faceId: null, thought }))
    setOffscreenNames((m) => new Map(m).set(activeBubbleId, name))
  }

  const draw = useDrawBox<'face' | 'bubble'>(
    panel.panelWidth,
    panel.panelHeight,
    (box, kind) => {
      const made = { id: nextId.current--, ...box }
      if (kind === 'bubble') {
        setNewBubbles((l) => [...l, made])
        setActiveBubbleId(made.id) // next: who says it
      } else {
        setNewFaces((l) => [...l, made])
        answer({ kind: 'face', faceId: made.id }) // drawn for the picked bubble, when there is one
      }
    },
    options.rotationTurns ?? 0,
  )

  const toggleThought = () => {
    if (activeBubbleId === null || !active || active.kind === 'narration') return
    setEdits((m) => new Map(m).set(activeBubbleId, { ...active, thought: !active.thought }))
  }

  const removeDrawnBubble = () => {
    if (activeBubbleId === null || activeBubbleId >= 0) return
    setRemoved((r) => new Set(r).add(activeBubbleId))
    setActiveBubbleId(null)
  }

  const needsSave = !allConfirmed && (bubbles.length > 0 || removed.size > 0)

  const confirm = async (): Promise<{ ok: boolean; visionUpdated: boolean }> => {
    try {
      const box = ({ x1, y1, x2, y2 }: Box) => ({ x1, y1, x2, y2 })
      const changes =
        visionCheck && vision?.aligned
          ? visionLineChanges(
              vision,
              (bubbleId) => answers.get(bubbleId),
              (bubbleId) => offscreenNames.get(bubbleId),
            )
          : []
      const { visionUpdated } = await getTrpc().labelling.saveSpeakers.mutate({
        panelId: panel.id,
        labels: bubbles.map((b) => {
          const a = answers.get(b.id)!
          const f = a.kind === 'face' ? faces.find((x) => x.id === a.faceId) : undefined
          // a face that has since disappeared cannot be the answer: say so as off-panel rather than save a dangling link
          return f
            ? { bubble: box(b), speaker: 'face' as const, face: box(f), thought: a.thought }
            : { bubble: box(b), speaker: a.kind === 'face' ? ('offscreen' as const) : a.kind, face: null, thought: a.thought }
        }),
        ...(changes.length > 0 ? { vision: changes } : {}),
      })
      // the drawn boxes come back from the saved labels on the refetch below
      setEdits(new Map())
      setOffscreenNames(new Map())
      setNewBubbles([])
      setNewFaces([])
      setRemoved(new Set())
      setActiveBubbleId(null)
      return { ok: true, visionUpdated }
    } catch (err) {
      reportError('Saving speakers', err)
      return { ok: false, visionUpdated: false }
    }
  }

  /** The card's face boxes are clickable too: with a bubble picked, a face click answers "who says this?". */
  const takeFaceClick = (faceId: number): boolean => {
    if (!open || activeBubbleId === null) return false
    answer({ kind: 'face', faceId })
    return true
  }

  if (!open)
    return {
      overlay: null,
      controls: null,
      confirm,
      takeFaceClick,
      allConfirmed,
      needsSave,
      confirmedCount: confirmed.size,
      bubbleCount: bubbles.length,
    }

  const overlay = (
    <>
      <SpeakerOverlay
        bubbles={bubbles}
        faces={faces}
        drawnFaces={drawnFaces}
        onPickFace={(id, point) => {
          if (activeBubbleId !== null) {
            answer({ kind: 'face', faceId: id })
            return
          }
          const face = drawnFaces.find((f) => f.id === id)
          if (face) options.onPickDrawnFace?.({ id: face.id, box: { x1: face.x1, y1: face.y1, x2: face.x2, y2: face.y2 } }, point)
        }}
        answers={answers}
        confirmed={confirmed}
        activeBubbleId={activeBubbleId}
        panelWidth={panel.panelWidth}
        panelHeight={panel.panelHeight}
        onPickBubble={(id) => setActiveBubbleId((cur) => (cur === id ? null : id))}
        visionLines={checking ? visionLines : undefined}
      />
      {checking &&
        bubbles.map((b) => {
          const line = visionLines.get(b.id)
          if (!line) return null
          const name = line.borrowed ? `${line.borrowed.name} · panel ${line.borrowed.panelIndex}` : (line.speakerName ?? 'unparsed')
          return (
            <span
              key={`vision-${b.id}`}
              className="pointer-events-none absolute z-[1] max-w-[12rem] truncate rounded bg-background/90 px-1 py-px text-[10px] font-medium leading-tight text-foreground shadow-sm ring-1 ring-border"
              style={{
                left: `${(b.x1 / panel.panelWidth) * 100}%`,
                top: `${(b.y2 / panel.panelHeight) * 100}%`,
                transform: 'translateY(-100%)',
              }}
              title={`Vision: ${describeVisionLine(line)}`}
            >
              Vision: {name}
            </span>
          )
        })}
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

  const controls = (
    <>
      {draw.armed ? (
        <span className="text-[12px] text-muted-foreground">
          Drag a box around the {draw.armed === 'face' ? "speaker's head" : 'bubble'}.
        </span>
      ) : activeBubbleId === null ? (
        <span className="text-[12px] text-muted-foreground">
          {visionCheck && vision && !vision.aligned
            ? `Vision wrote ${vision.lineCount} line${vision.lineCount === 1 ? '' : 's'} for ${vision.bubbleCount} bubble${vision.bubbleCount === 1 ? '' : 's'} — counts must match to map them, so label by hand (stored dialogue will not change).`
            : bubbles.length === 0
              ? 'No bubble found here. Draw one if the detector missed it.'
              : allConfirmed
                ? 'Speakers confirmed. Click a bubble to change one.'
                : checking
                  ? 'Dashed = Vision suggestion. Click a bubble, then the face that says it; Confirm also updates Vision dialogue.'
                  : 'Dashed = a guess. Click a bubble, then the face that says it.'}
        </span>
      ) : (
        <>
          <span className="text-[12px] text-muted-foreground">{describe(active)}. Click a face, or:</span>
          {activeVisionLine && (
            <span
              className="max-w-full truncate text-[11px] text-muted-foreground"
              title={`Vision: ${describeVisionLine(activeVisionLine)}`}
            >
              Vision: {describeVisionLine(activeVisionLine)}
            </span>
          )}
          {checking && otherCharacters.length > 0 && (
            <Select value={activeCharacter ?? undefined} onValueChange={chooseOffscreenCharacter}>
              <SelectTrigger
                size="sm"
                className="h-7 text-[12px]"
                title="Assign this bubble to a character seen in another panel (saved as off-panel; updates Vision dialogue)"
              >
                <SelectValue placeholder="Other-panel character" />
              </SelectTrigger>
              <SelectContent>
                {otherCharacters.map((c) => (
                  <SelectItem key={c.name} value={c.name}>
                    {c.name}
                    {c.panelIndexes.length > 0 ? ` · panel ${c.panelIndexes.join(', ')}` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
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
    </>
  )

  return { overlay, controls, confirm, takeFaceClick, allConfirmed, needsSave, confirmedCount: confirmed.size, bubbleCount: bubbles.length }
}

const same = (a: Speaker | undefined, b: Speaker | undefined) =>
  Boolean(a && b) && a!.kind === b!.kind && a!.faceId === b!.faceId && a!.thought === b!.thought

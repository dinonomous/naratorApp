import { useMemo, useRef, useState } from 'react'
import { Check, MessageCircle, ScanFace, SquareDashed, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { FaceBoxOverlay, type Face } from '@/components/FaceBoxOverlay'
import { FaceTagMenu } from '@/components/chapter/FaceTagMenu'
import { SPEAKER_LABELLING, SpeakerOverlay, describe, readSpeakersPref, writeSpeakersPref } from '@/components/chapter/SpeakerOverlay'
import { guess, resolveLabels, type Box, type Speaker } from '~/features/cast/speakers'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Panel = RouterOutputs['panels']['listForChapter'][number]
type CastMember = RouterOutputs['characters']['list'][number]

/**
 * One panel with its face boxes: click a box to name who it is. Cast ID's view
 * shows it beside the face groups, for the panel a group's link points at.
 */
export function PanelCard({
  panel,
  characters,
  onDeleted,
  onFaceAssigned,
  speakers,
}: {
  panel: Panel
  characters: CastMember[]
  onDeleted: (id: number) => void
  /** Refetch after a face gets a name — the picked/created character may be new too. */
  onFaceAssigned?: () => void | Promise<void>
  /** The view's "Label speakers" switch: when set it decides whether this card's speaker editor is open. */
  speakers?: boolean
}) {
  const [showFaces, setShowFaces] = useState(true)

  // Which detected face the FaceTagMenu is open for, and where to anchor it —
  // set together from the box's own click event, cleared together on close.
  const [activeFace, setActiveFace] = useState<Face | null>(null)
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const [assigning, setAssigning] = useState(false)

  // Speaker labels (docs/training/speaker-assignment.md): who speaks each bubble. A bubble's answer is, in order, what
  // was just clicked here, else the saved label, else a nearest-face guess. Nothing is stored until Confirm, which
  // saves the whole panel, guesses included: one click when the guesses are right, which is most panels.
  const [ownSpeakers, setShowSpeakers] = useState(readSpeakersPref)
  const showSpeakers = SPEAKER_LABELLING && (speakers ?? ownSpeakers)
  const [activeBubbleId, setActiveBubbleId] = useState<number | null>(null)
  const [edits, setEdits] = useState<Map<number, Speaker>>(new Map())
  const [savingSpeakers, setSavingSpeakers] = useState(false)

  // Boxes a person draws where the detector found nothing: a missed bubble, or a speaker whose head is turned away
  // and was never a "face". They exist only as label geometry (ids below zero, never a panel_bubbles / panel_faces
  // row), so framing, cleaning and castId are untouched. `removed` = drawn bubbles deleted here, dropped on Confirm.
  const [draw, setDraw] = useState<'face' | 'bubble' | null>(null)
  const [draft, setDraft] = useState<Box | null>(null)
  const [newBubbles, setNewBubbles] = useState<(Box & { id: number })[]>([])
  const [newFaces, setNewFaces] = useState<(Box & { id: number })[]>([])
  const [removed, setRemoved] = useState<Set<number>>(new Set())
  const nextId = useRef(-1000) // far below resolveLabels' -1, -2, ... so the two never collide
  const dragFrom = useRef<{ x: number; y: number } | null>(null)

  const resolved = useMemo(
    () => resolveLabels(panel.speakerLabels, panel.bubbles, panel.faces),
    [panel.speakerLabels, panel.bubbles, panel.faces],
  )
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

  const toggleThought = () => {
    if (activeBubbleId === null || !active || active.kind === 'narration') return
    setEdits((m) => new Map(m).set(activeBubbleId, { ...active, thought: !active.thought }))
  }

  /** Pointer position in the panel crop's own pixels, the space every box here is stored in. */
  const cropPoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, Math.round(v)))
    return {
      x: clamp(((e.clientX - r.left) / r.width) * panel.panelWidth, panel.panelWidth),
      y: clamp(((e.clientY - r.top) / r.height) * panel.panelHeight, panel.panelHeight),
    }
  }

  const finishDraw = () => {
    const box = draft
    const kind = draw
    dragFrom.current = null
    setDraft(null)
    setDraw(null)
    if (!box || !kind || box.x2 - box.x1 < MIN_DRAWN || box.y2 - box.y1 < MIN_DRAWN) return // a stray click, not a box
    const made = { id: nextId.current--, ...box }
    if (kind === 'bubble') {
      setNewBubbles((l) => [...l, made])
      setActiveBubbleId(made.id) // next: who says it
    } else {
      setNewFaces((l) => [...l, made])
      answer({ kind: 'face', faceId: made.id }) // drawn for the picked bubble, when there is one
    }
  }

  const removeDrawnBubble = () => {
    if (activeBubbleId === null || activeBubbleId >= 0) return
    setRemoved((r) => new Set(r).add(activeBubbleId))
    setActiveBubbleId(null)
  }

  const confirmSpeakers = async () => {
    setSavingSpeakers(true)
    try {
      const box = ({ x1, y1, x2, y2 }: Box) => ({ x1, y1, x2, y2 })
      const { labelledPanels } = await getTrpc().panels.saveSpeakers.mutate({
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
      await onFaceAssigned?.()
    } catch (err) {
      reportError('Saving speakers', err)
    } finally {
      setSavingSpeakers(false)
    }
  }

  const remove = async () => {
    try {
      await getTrpc().panels.remove.mutate(panel.id)
      onDeleted(panel.id)
    } catch (err) {
      toast.error(`Failed to delete panel ${panel.panelIndex}`, { description: String(err) })
    }
  }

  const closeFaceMenu = () => {
    setActiveFace(null)
    setMenuAnchor(null)
  }

  /** Shared by both FaceTagMenu branches — only `name`/`description`/`mode` differ. */
  const submitFaceAssignment = async (name: string, description: string | undefined, mode: 'replace' | 'add', successMessage: string) => {
    if (!activeFace) return
    setAssigning(true)
    try {
      await getTrpc().characters.assignDetectedFace.mutate({ faceId: activeFace.id, name, description, mode })
      toast.success(successMessage)
      closeFaceMenu()
      await onFaceAssigned?.()
    } catch (err) {
      toast.error('Failed to assign character', { description: String(err) })
    } finally {
      setAssigning(false)
    }
  }

  const pickExistingCharacter = (character: CastMember) =>
    submitFaceAssignment(character.name, undefined, 'add', `Added a reference to “${character.name}”`)

  const createNewCharacter = (name: string, description: string) =>
    submitFaceAssignment(name, description || undefined, 'replace', `Saved character “${name}”`)

  const unassignFace = async () => {
    if (!activeFace) return
    setAssigning(true)
    try {
      await getTrpc().characters.unassignDetectedFace.mutate(activeFace.id)
      toast.success('Unassigned')
      closeFaceMenu()
      await onFaceAssigned?.()
    } catch (err) {
      toast.error('Failed to unassign', { description: String(err) })
    } finally {
      setAssigning(false)
    }
  }

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="relative">
        {panel.imageUrl && (
          // width/height are what make loading="lazy" actually lazy: without them
          // every card collapses to zero height, so the browser sees the whole
          // chapter inside the viewport and fetches every crop at once.
          <img
            src={panel.imageUrl}
            alt={`Panel ${panel.panelIndex}`}
            className="w-full"
            loading="lazy"
            decoding="async"
            width={panel.panelWidth}
            height={panel.panelHeight}
          />
        )}
        {showFaces && (
          <FaceBoxOverlay
            faces={panel.faces}
            panelWidth={panel.panelWidth}
            panelHeight={panel.panelHeight}
            onSelect={(face, point) => {
              // with a bubble picked, a face click answers "who says this?" instead of opening the name menu
              if (showSpeakers && activeBubbleId !== null) return answer({ kind: 'face', faceId: face.id })
              setActiveFace(face)
              setMenuAnchor(point)
            }}
          />
        )}
        {showSpeakers && (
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
        )}
        {showSpeakers &&
          bubbles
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
        {showSpeakers && draw && (
          // Above every box while armed, so a drag that starts on a face or a bubble still draws.
          <div
            className="absolute inset-0 z-10 cursor-crosshair touch-none"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              dragFrom.current = cropPoint(e)
            }}
            onPointerMove={(e) => {
              const from = dragFrom.current
              if (!from) return
              const to = cropPoint(e)
              setDraft({ x1: Math.min(from.x, to.x), y1: Math.min(from.y, to.y), x2: Math.max(from.x, to.x), y2: Math.max(from.y, to.y) })
            }}
            onPointerUp={finishDraw}
            onPointerCancel={finishDraw}
          >
            {draft && (
              <div
                className={cn('absolute border-2 border-dashed', draw === 'face' ? 'border-[#3fbf7f]' : 'border-brand')}
                style={{
                  left: `${(draft.x1 / panel.panelWidth) * 100}%`,
                  top: `${(draft.y1 / panel.panelHeight) * 100}%`,
                  width: `${((draft.x2 - draft.x1) / panel.panelWidth) * 100}%`,
                  height: `${((draft.y2 - draft.y1) / panel.panelHeight) * 100}%`,
                }}
              />
            )}
          </div>
        )}
        {/* Reading order, like the page number of a printed chapter. */}
        <span className="order-tag absolute left-2 top-2">{panel.panelIndex}</span>
        {panel.textOnly && (
          <span
            className="absolute right-2 top-2 rounded-full bg-background/90 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
            title="Only lettering: read by OCR, not narrated on its own"
          >
            Text only
          </span>
        )}
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-linear-to-t from-black/60 to-transparent p-1.5">
          <div className="flex items-center gap-1.5">
            {panel.faces.length > 0 && (
              <Button
                size="icon"
                variant="ghost"
                className={cn('size-6 text-white hover:bg-white/20 hover:text-white', showFaces && 'bg-white/20')}
                title={`${panel.faces.filter((f) => f.name).length}/${panel.faces.length} faces identified — click to toggle boxes`}
                onClick={() => setShowFaces((v) => !v)}
              >
                <ScanFace className="size-3.5" />
              </Button>
            )}
            {SPEAKER_LABELLING && (
              <Button
                size="icon"
                variant="ghost"
                className={cn('size-6 text-white hover:bg-white/20 hover:text-white', showSpeakers && 'bg-white/20')}
                title={`${confirmed.size}/${bubbles.length} bubbles have a confirmed speaker — click to ${showSpeakers ? 'hide' : 'edit'} speakers`}
                onClick={() => {
                  if (speakers !== undefined) return // the view's switch owns it
                  writeSpeakersPref(!showSpeakers)
                  setShowSpeakers(!showSpeakers)
                  setActiveBubbleId(null)
                }}
              >
                {allConfirmed ? <Check className="size-3.5" /> : <MessageCircle className="size-3.5" />}
              </Button>
            )}
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="size-6 text-white hover:bg-white/20 hover:text-white"
                aria-label={`Delete panel ${panel.panelIndex}`}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete panel {panel.panelIndex}?</AlertDialogTitle>
                <AlertDialogDescription>
                  This removes the panel and every vision/narration/audio result for it. This can&apos;t be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={remove}>Delete</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        {/* Face-tag popup: opened by clicking a box castId already drew, not
            by drawing a new one — the model finds every face, the user's job
            is confirming or correcting what it found. */}
        {activeFace && menuAnchor && (
          <FaceTagMenu
            anchor={menuAnchor}
            imageUrl={panel.imageUrl ?? ''}
            box={activeFace}
            natSize={{ w: panel.panelWidth, h: panel.panelHeight }}
            characters={characters}
            busy={assigning}
            onPickExisting={pickExistingCharacter}
            onCreateNew={createNewCharacter}
            onUnassign={unassignFace}
            onClose={closeFaceMenu}
            subtitle={
              activeFace.name
                ? `Model says ${activeFace.name} — confirm or correct`
                : `Model guessed ${activeFace.best} but wasn't confident`
            }
            highlightName={activeFace.name ?? activeFace.best}
            named={activeFace.name !== null}
          />
        )}
      </div>
      {showSpeakers && (
        <div className="flex flex-wrap items-center gap-1.5 border-t p-2">
          {draw ? (
            <span className="text-[12px] text-muted-foreground">
              Drag a box around the {draw === 'face' ? "speaker's head" : 'bubble'}.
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
            variant={draw === 'face' ? 'default' : 'secondary'}
            onClick={() => setDraw(draw === 'face' ? null : 'face')}
            title="Draw the speaker's head when it was not detected: turned away, cropped, or simply missed"
          >
            <SquareDashed /> Face
          </Button>
          <Button
            size="sm"
            variant={draw === 'bubble' ? 'default' : 'secondary'}
            onClick={() => {
              setActiveBubbleId(null)
              setDraw(draw === 'bubble' ? null : 'bubble')
            }}
            title="Draw a bubble the detector missed"
          >
            <SquareDashed /> Bubble
          </Button>
          {!allConfirmed && (bubbles.length > 0 || removed.size > 0) && (
            <Button size="sm" className="ml-auto" disabled={savingSpeakers} onClick={confirmSpeakers}>
              <Check /> Confirm {bubbles.length}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

const same = (a: Speaker | undefined, b: Speaker | undefined) =>
  Boolean(a && b) && a!.kind === b!.kind && a!.faceId === b!.faceId && a!.thought === b!.thought

/** Crop pixels. Below this a drag is a stray click, not a box someone meant. */
const MIN_DRAWN = 12

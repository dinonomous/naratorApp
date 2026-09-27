import { useEffect, useState } from 'react'
import { Loader2, Play, ScanFace, Trash2 } from 'lucide-react'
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
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Panel = RouterOutputs['panels']['listForChapter'][number]
type CastMember = RouterOutputs['characters']['list'][number]

/** A mood, not a status: a neutral chip with a coloured dot, never an alarm-red badge. */
const EMOTION_DOT: Record<string, string> = {
  tension: 'bg-[#d2472a]',
  hype: 'bg-[#e0a548]',
  sadness: 'bg-[#6f8fd8]',
  humor: 'bg-[#c68be0]',
  warmth: 'bg-[#e39a6b]',
  neutral: 'bg-[#a29e96]',
}

export function PanelCard({
  panel,
  seriesSlug,
  chapterNumber,
  characters,
  onDeleted,
  onNarrationSaved,
  onFaceAssigned,
}: {
  panel: Panel
  seriesSlug: string
  chapterNumber: number
  characters: CastMember[]
  onDeleted: (id: number) => void
  onNarrationSaved: () => void
  /** Refetch after a face gets a name — the picked/created character may be new too. */
  onFaceAssigned?: () => void | Promise<void>
}) {
  const [narration, setNarration] = useState(panel.narration ?? '')
  const [saving, setSaving] = useState(false)
  const [showAudio, setShowAudio] = useState(false)
  const [showFaces, setShowFaces] = useState(true)

  // Which detected face the FaceTagMenu is open for, and where to anchor it —
  // set together from the box's own click event, cleared together on close.
  const [activeFace, setActiveFace] = useState<Face | null>(null)
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const [assigning, setAssigning] = useState(false)

  // Panel cards stay mounted (keyed by id) across `refetchPanels()` calls, so
  // if this panel's narration changes server-side for any reason other than
  // this card's own save (e.g. the pipeline re-running narration while the
  // workspace is open), sync the textarea instead of showing stale text.
  useEffect(() => {
    setNarration(panel.narration ?? '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel.narration])

  const dirty = narration !== (panel.narration ?? '')

  const saveNarration = async () => {
    setSaving(true)
    try {
      await getTrpc().narration.refreshPanel.mutate({
        seriesSlug,
        chapterNumber,
        panelIndex: panel.panelIndex,
        narration,
      })
      onNarrationSaved()
      toast.success(`Panel ${panel.panelIndex} narration updated`, {
        description: 'Manual edits reset that panel’s pacing to defaults. Re-run the video stage to hear this change in the final render.',
      })
    } catch (err) {
      toast.error('Failed to save narration', { description: String(err) })
    } finally {
      setSaving(false)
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
  const submitFaceAssignment = async (
    name: string,
    description: string | undefined,
    mode: 'replace' | 'add',
    successMessage: string,
  ) => {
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
    // The id is the scroll target for a face group's panel links.
    <div id={`panel-${panel.id}`} className="mb-3 break-inside-avoid overflow-hidden rounded-lg border bg-card">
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
              setActiveFace(face)
              setMenuAnchor(point)
            }}
          />
        )}
        {/* Reading order, like the page number of a printed chapter. */}
        <span className="order-tag absolute left-2 top-2">{panel.panelIndex}</span>
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/60 to-transparent p-1.5">
          <div className="flex items-center gap-1.5">
            {panel.emotion && (
              <span className="flex h-5 items-center gap-1.5 rounded-full bg-black/55 px-2 text-[11px] text-white">
                <span className={cn('size-1.5 rounded-full', EMOTION_DOT[panel.emotion] ?? EMOTION_DOT.neutral)} />
                {panel.emotion}
              </span>
            )}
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
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="icon" variant="ghost" className="size-6 text-white hover:bg-white/20 hover:text-white" aria-label={`Delete panel ${panel.panelIndex}`}>
                <Trash2 className="size-3.5" />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete panel {panel.panelIndex}?</AlertDialogTitle>
                <AlertDialogDescription>
                  This removes the panel and every vision/narration/audio result for it. This can&apos;t
                  be undone.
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

      <div className="space-y-2 p-2">
        {/* The narrator's line, in a caption box: it reads as a caption until you click into it. */}
        <textarea
          value={narration}
          onChange={(e) => setNarration(e.target.value)}
          rows={2}
          placeholder="No narration for this panel"
          className="caption-box field-sizing-content resize-none placeholder:font-sans placeholder:text-[12px]"
          data-selectable
        />
        {(panel.audioUrl || dirty) && (
          <div className="flex items-center gap-2">
            {panel.audioUrl &&
              (showAudio ? (
                <audio src={panel.audioUrl} controls autoPlay className="h-8 min-w-0 flex-1" />
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setShowAudio(true)} title="Play this panel's narration">
                  <Play /> Listen
                </Button>
              ))}
            {dirty && (
              <Button size="sm" className="ml-auto" onClick={saveNarration} disabled={saving}>
                {saving && <Loader2 className="animate-spin" />}
                Save &amp; re-voice
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { Play, ScanFace, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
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

function emotionVariant(emotion: string | null): 'destructive' | 'warning' | 'secondary' | 'success' {
  if (emotion === 'tension') return 'destructive'
  if (emotion === 'hype') return 'warning'
  if (emotion === 'sadness') return 'secondary'
  return 'success'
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
          // eslint-disable-next-line @next/next/no-img-element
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
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/70 to-transparent p-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-white">#{panel.panelIndex}</span>
            {panel.emotion && <Badge variant={emotionVariant(panel.emotion)}>{panel.emotion}</Badge>}
            {panel.faces.length > 0 && (
              <Button
                size="icon"
                variant="ghost"
                className={cn('size-7 text-white hover:text-white', showFaces && 'bg-white/20')}
                title={`${panel.faces.filter((f) => f.name).length}/${panel.faces.length} faces identified — click to toggle boxes`}
                onClick={() => setShowFaces((v) => !v)}
              >
                <ScanFace className="size-3.5" />
              </Button>
            )}
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="icon" variant="ghost" className="size-7 text-white hover:text-white">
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

      <div className="space-y-2 p-3">
        {panel.audioUrl &&
          (showAudio ? (
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <audio src={panel.audioUrl} controls className="w-full" />
          ) : (
            <Button size="sm" variant="outline" onClick={() => setShowAudio(true)}>
              <Play /> Play narration
            </Button>
          ))}

        <Textarea
          value={narration}
          onChange={(e) => setNarration(e.target.value)}
          rows={3}
          placeholder="(no narration)"
        />
        <Button size="sm" onClick={saveNarration} disabled={!dirty || saving}>
          Save &amp; regenerate audio
        </Button>
      </div>
    </div>
  )
}

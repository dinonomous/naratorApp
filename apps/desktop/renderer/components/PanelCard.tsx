import { useState } from 'react'
import { ScanFace, Trash2 } from 'lucide-react'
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

/**
 * One panel with its face boxes: click a box to name who it is. Cast ID's view
 * shows it beside the face groups, for the panel a group's link points at.
 */
export function PanelCard({
  panel,
  characters,
  onDeleted,
  onFaceAssigned,
}: {
  panel: Panel
  characters: CastMember[]
  onDeleted: (id: number) => void
  /** Refetch after a face gets a name — the picked/created character may be new too. */
  onFaceAssigned?: () => void | Promise<void>
}) {
  const [showFaces, setShowFaces] = useState(true)

  // Which detected face the FaceTagMenu is open for, and where to anchor it —
  // set together from the box's own click event, cleared together on close.
  const [activeFace, setActiveFace] = useState<Face | null>(null)
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const [assigning, setAssigning] = useState(false)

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
              setActiveFace(face)
              setMenuAnchor(point)
            }}
          />
        )}
        {/* Reading order, like the page number of a printed chapter. */}
        <span className="order-tag absolute left-2 top-2">{panel.panelIndex}</span>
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
    </div>
  )
}

import { useState } from 'react'
import { Clapperboard, ScanFace, Trash2 } from 'lucide-react'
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
import { FaceBoxOverlay, type Face } from './FaceBoxOverlay'
import { FaceTagMenu } from './FaceTagMenu'
import { useFaceTagging } from './useFaceTagging'
import { usePanelLabelling } from '@/components/dev/PanelLabelling'
import { useLabelling } from '@/components/dev/LabellingContext'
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
}: {
  panel: Panel
  characters: CastMember[]
  onDeleted: (id: number) => void
  /** Refetch after a face gets a name — the picked/created character may be new too. */
  onFaceAssigned?: () => void | Promise<void>
}) {
  const [showFaces, setShowFaces] = useState(true)
  const [drawnFaceMenu, setDrawnFaceMenu] = useState<{
    box: { x1: number; y1: number; x2: number; y2: number }
    anchor: { x: number; y: number }
  } | null>(null)
  const [assigningDrawn, setAssigningDrawn] = useState(false)

  const tagging = useFaceTagging<Face>(onFaceAssigned)
  const { activeFace, menuAnchor } = tagging
  const lab = useLabelling()

  // Dev builds only: the speaker / free-text label editors (components/dev). Null pieces in a packaged build.
  const labelling = usePanelLabelling(panel, onFaceAssigned, (face, point) => setDrawnFaceMenu({ box: face.box, anchor: point }))
  const rotation = labelling.previewTurns
  const rotated = rotation !== 0 && panel.panelWidth > 0 && panel.panelHeight > 0
  const oddRotation = rotation % 2 === 1

  const tagDrawnFace = async (target: { name: string; description?: string; mode: 'add' | 'replace' }, success: string) => {
    if (!drawnFaceMenu) return
    setAssigningDrawn(true)
    try {
      await getTrpc().labelling.tagDrawnFace.mutate({ panelId: panel.id, box: drawnFaceMenu.box, ...target })
      toast.success(success)
      setDrawnFaceMenu(null)
      await onFaceAssigned?.()
      await lab?.refetch()
    } catch (err) {
      reportError('Failed to assign character', err)
    } finally {
      setAssigningDrawn(false)
    }
  }

  const remove = async () => {
    try {
      await getTrpc().panels.remove.mutate(panel.id)
      onDeleted(panel.id)
    } catch (err) {
      reportError(`Failed to delete panel ${panel.panelIndex}`, err)
    }
  }

  const overlay = (
    <>
      {showFaces && (
        <FaceBoxOverlay
          faces={panel.faces}
          panelWidth={panel.panelWidth}
          panelHeight={panel.panelHeight}
          onSelect={(face, point) => {
            // with a bubble picked, a face click answers "who says this?" instead of opening the name menu
            if (labelling.takeFaceClick(face.id)) return
            tagging.open(face, point)
          }}
        />
      )}
      {labelling.overlay}
    </>
  )

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="relative">
        {panel.imageUrl && rotated ? (
          // Dev rotation label: preview the panel turned upright; image and label overlays rotate together.
          <div
            className="relative w-full overflow-hidden"
            style={{
              aspectRatio: oddRotation ? `${panel.panelHeight} / ${panel.panelWidth}` : `${panel.panelWidth} / ${panel.panelHeight}`,
            }}
          >
            <div
              className="absolute left-1/2 top-1/2"
              style={{
                width: oddRotation ? `${(panel.panelWidth / panel.panelHeight) * 100}%` : '100%',
                aspectRatio: `${panel.panelWidth} / ${panel.panelHeight}`,
                transform: `translate(-50%, -50%) rotate(${rotation * 90}deg)`,
              }}
            >
              <img src={panel.imageUrl} alt={`Panel ${panel.panelIndex}`} className="w-full" loading="lazy" decoding="async" />
              {overlay}
            </div>
          </div>
        ) : (
          <>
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
            {overlay}
          </>
        )}
        {/* Reading order, like the page number of a printed chapter. */}
        <span className="order-tag absolute left-2 top-2">{panel.panelIndex}</span>
        {panel.framedAnimationUrl && (
          <span
            className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-background/90 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
            title="Animated in the episode: vision sees its frames and the video loops them"
          >
            <Clapperboard className="size-3" aria-hidden />
            Animated
          </span>
        )}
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
            {labelling.buttons}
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
        {drawnFaceMenu && (
          <FaceTagMenu
            anchor={drawnFaceMenu.anchor}
            imageUrl={panel.imageUrl ?? ''}
            box={drawnFaceMenu.box}
            natSize={{ w: panel.panelWidth, h: panel.panelHeight }}
            characters={characters}
            busy={assigningDrawn}
            onPickExisting={(c) => void tagDrawnFace({ name: c.name, mode: 'add' }, `Added a reference to “${c.name}”`)}
            onCreateNew={(name, description) =>
              void tagDrawnFace({ name, description: description || undefined, mode: 'replace' }, `Saved character “${name}”`)
            }
            onUnassign={() => {}}
            onClose={() => setDrawnFaceMenu(null)}
            subtitle="Hand-drawn face — pick who this is, or add someone new"
            named={false}
          />
        )}
        {activeFace && menuAnchor && (
          <FaceTagMenu
            anchor={menuAnchor}
            imageUrl={panel.imageUrl ?? ''}
            box={activeFace}
            natSize={{ w: panel.panelWidth, h: panel.panelHeight }}
            characters={characters}
            busy={tagging.assigning}
            onPickExisting={tagging.pickExisting}
            onCreateNew={tagging.createNew}
            onUnassign={tagging.unassign}
            onClose={tagging.close}
            subtitle={
              activeFace.name
                ? `Model says ${activeFace.name} — confirm or correct`
                : `Model guessed ${activeFace.best} but wasn't confident`
            }
            highlightName={activeFace.name ?? activeFace.best}
            named={activeFace.name !== null}
            rankFaceIds={[activeFace.id]}
          />
        )}
      </div>
      {labelling.footer}
    </div>
  )
}

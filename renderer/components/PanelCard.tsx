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
import { FaceBoxOverlay } from '@/components/FaceBoxOverlay'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Panel = RouterOutputs['panels']['listForChapter'][number]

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
  onDeleted,
  onNarrationSaved,
}: {
  panel: Panel
  seriesSlug: string
  chapterNumber: number
  onDeleted: (id: number) => void
  onNarrationSaved: () => void
}) {
  const [narration, setNarration] = useState(panel.narration ?? '')
  const [saving, setSaving] = useState(false)
  const [showAudio, setShowAudio] = useState(false)
  const [showFaces, setShowFaces] = useState(true)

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

  return (
    <div className="mb-3 break-inside-avoid overflow-hidden rounded-lg border bg-card">
      <div className="relative">
        {panel.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={panel.imageUrl} alt={`Panel ${panel.panelIndex}`} className="w-full" loading="lazy" />
        )}
        {showFaces && (
          <FaceBoxOverlay
            faces={panel.faces}
            panelWidth={panel.panelWidth}
            panelHeight={panel.panelHeight}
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

import { useState } from 'react'
import { Crop, Image, ImageOff, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { StagePane } from '../StagePane'
import { RawImageBboxCanvas } from '../canvas/RawImageBboxCanvas'
import { FramingEditor } from '../framing/FramingEditor'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['getByNumber']
type Panel = RouterOutputs['panels']['listForChapter'][number]
type CastMember = RouterOutputs['characters']['list'][number]

const TABS = [
  { id: 'canvas', label: 'Canvas', icon: Image },
  { id: 'frames', label: 'Frames', icon: Crop },
] as const

/**
 * Chunk's view: the page's panel boxes (Canvas) and, inside each panel, the
 * rect the video frames (Frames). Only one tab is mounted at a time — both
 * own window keys (⌫ deletes a panel on one, clears a frame on the other).
 */
export function ChunkView({
  chapter,
  panels,
  characters,
  onPanelsChanged,
  onClose,
}: {
  chapter: Chapter | null
  panels: Panel[]
  characters: CastMember[]
  onPanelsChanged: () => void | Promise<void>
  onClose: () => void
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('canvas')
  const [framing, setFraming] = useState(false)
  const current = panels.length === 0 ? 'canvas' : tab

  // The frame model over every panel without a hand frame: chapters chunked before it existed, or a new model.
  const autoFrame = async () => {
    if (!chapter) return
    setFraming(true)
    try {
      const { framed } = await getTrpc().panels.autoFrame.mutate({ chapterId: chapter.id })
      toast.success(framed ? `Framed ${framed} panels` : 'Nothing to frame: every panel has a hand frame')
      await onPanelsChanged()
    } catch (err) {
      reportError('Auto-frame', err)
    } finally {
      setFraming(false)
    }
  }

  return (
    <StagePane
      stage="chunk"
      onClose={onClose}
      toolbar={
        chapter?.hasRawImage && (
          <>
            {TABS.map((t) => (
              <Button
                key={t.id}
                size="sm"
                variant={current === t.id ? 'secondary' : 'ghost'}
                aria-pressed={current === t.id}
                onClick={() => setTab(t.id)}
                disabled={t.id === 'frames' && panels.length === 0}
                title={t.id === 'frames' && panels.length === 0 ? 'Detect panels first' : undefined}
              >
                <t.icon />
                {t.label}
              </Button>
            ))}
            {current === 'frames' && (
              <Button
                size="sm"
                variant="ghost"
                onClick={autoFrame}
                disabled={framing}
                title="Run the frame model on every panel without a hand frame"
              >
                <Sparkles />
                {framing ? 'Framing…' : 'Auto-frame'}
              </Button>
            )}
          </>
        )
      }
    >
      {!chapter?.hasRawImage ? (
        <EmptyState
          icon={ImageOff}
          title="This chapter has no image yet"
          description="Pull it from the pipeline to start cutting it into panels."
          className="m-3 flex-1"
        />
      ) : current === 'canvas' ? (
        // Half the pane, not all of it: manhwa pages are tall narrow strips, and
        // stretching one wide multiplies how far there is to scroll. The tools
        // take the spare width beside it rather than height above it.
        <RawImageBboxCanvas
          imageRevision={chapter.imageRevision}
          chapterId={chapter.id}
          panels={panels}
          characters={characters}
          onPanelsChanged={onPanelsChanged}
          className="rounded-none border-0"
          side
        />
      ) : (
        <FramingEditor panels={panels} onSaved={onPanelsChanged} />
      )}
    </StagePane>
  )
}

import { useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { Images, Loader2, Scissors } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PanelCard } from '@/components/PanelCard'
import { ChapterHeader } from '@/components/chapter/ChapterHeader'
import { PipelineSidebar } from '@/components/chapter/PipelineSidebar'
import { RawImageBboxCanvas } from '@/components/chapter/RawImageBboxCanvas'
import { useChapter } from '@/hooks/useChapter'
import { useChapters } from '@/hooks/useChapters'
import { usePanels } from '@/hooks/usePanels'
import { useCharacters } from '@/hooks/useCharacters'
import { usePipelineRun, type ChapterStage } from '@/hooks/usePipelineRun'
import { useQueryParam } from '@/hooks/useQueryParam'
import { getTrpc } from '@/lib/trpc'

/**
 * Three-pane chapter workspace: the raw image with editable panel boxes, the
 * panel gallery with its narration, and the pipeline controls. Each pane
 * scrolls independently — the page itself never does.
 */
export default function ChapterWorkspacePage() {
  const slug = useQueryParam('slug')
  const chapterParam = useQueryParam('chapter')
  const chapterNumber = chapterParam !== undefined ? Number(chapterParam) : undefined

  const { chapter, loading: chapterLoading, notFound, refetch: refetchChapter } = useChapter(
    slug,
    chapterNumber,
  )
  const { chapters } = useChapters(slug)
  const { panels, loading: panelsLoading, refetch: refetchPanels } = usePanels(chapter?.id)
  const { characters, refetch: refetchCharacters } = useCharacters(slug)

  const [videoStale, setVideoStale] = useState(false)
  // Set when a face is re-tagged: castId/vision already ran with the old names,
  // so what the narrator was told about this chapter is now out of date.
  const [castStale, setCastStale] = useState(false)
  const [clearSummary, setClearSummary] = useState(true)
  const [clearRecentChunks, setClearRecentChunks] = useState(false)

  const pipeline = usePipelineRun(slug ?? '', chapterNumber ?? 0, {
    onComplete: () => {
      refetchChapter()
      refetchPanels()
      setVideoStale(false)
    },
    onStageDone: (stage) => {
      refetchChapter()
      refetchPanels()
      if (stage === 'video') setVideoStale(false)
      if (stage === 'vision') setCastStale(false)
    },
  })

  // Chunk is a background run of its own (it is not in STAGE_ORDER — a re-chunk
  // deletes every panel), so it can't go through pipeline.start().
  const runFromStage = async (stage: ChapterStage) => {
    if (stage === 'chunk') await pipeline.startChunk()
    else await pipeline.start(stage)
  }

  const resetPipeline = async () => {
    if (!chapter) return
    try {
      await getTrpc().chapters.reset.mutate({
        chapterId: chapter.id,
        clearSummary,
        clearRecentChunks,
      })
      await Promise.all([refetchChapter(), pipeline.refreshStatus(), refetchPanels()])
      toast.success('Pipeline reset — vision through video cleared, panels kept')
    } catch (err) {
      toast.error('Failed to reset pipeline', { description: String(err) })
    }
  }

  if (!slug || chapterNumber === undefined) return null

  if (chapterLoading && !chapter) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (notFound) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          title={`Chapter ${chapterNumber} not found`}
          description={`No chapter with that number is stored for ${slug}.`}
          action={
            <Button asChild>
              <Link href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}>
                Back to chapters
              </Link>
            </Button>
          }
        />
      </div>
    )
  }

  // Only chapters with a raw image are navigable — the workspace has nothing
  // to show for a merely-registered one.
  const openable = new Set(chapters.filter((c) => c.rawImageUrl).map((c) => c.chapterNumber))
  const chunking = pipeline.stages.find((s) => s.stage === 'chunk')?.status === 'running'
  const audioReady = pipeline.stages.find((s) => s.stage === 'tts')?.status === 'done'

  return (
    <>
      <Head>
        <title>{`${slug} · Chapter ${chapterNumber} — naratorApp`}</title>
      </Head>

      <ChapterHeader
        slug={slug}
        chapterNumber={chapterNumber}
        chapter={chapter}
        hasPrev={openable.has(chapterNumber - 1)}
        hasNext={openable.has(chapterNumber + 1)}
      />

      <div className="flex min-h-0 flex-1 gap-4 overflow-hidden p-4">
        {chapter?.rawImageUrl && (
          <aside className="w-[clamp(20rem,28%,32rem)] shrink-0">
            <RawImageBboxCanvas
              imageUrl={chapter.rawImageUrl}
              chapterId={chapter.id}
              panels={panels}
              characters={characters}
              onPanelsChanged={refetchPanels}
            />
          </aside>
        )}

        <section className="flex min-w-0 flex-1 flex-col">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="section-label">Panels {panels.length > 0 && `(${panels.length})`}</h2>

            {castStale && (
              <div className="flex items-center gap-2 rounded-md border border-warning/25 bg-warning/10 px-3 py-1.5 text-xs font-medium text-warning">
                Character tags changed — vision and narration still hold the old names.
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => runFromStage('castId')}
                >
                  Re-run from Cast ID
                </Button>
              </div>
            )}

            {videoStale && audioReady && (
              <div className="flex items-center gap-2 rounded-md border border-warning/25 bg-warning/10 px-3 py-1.5 text-xs font-medium text-warning">
                Narration changed — the rendered video is out of date.
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => runFromStage('video')}
                >
                  Re-run video
                </Button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar">
            {panelsLoading ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : panels.length === 0 ? (
              <EmptyState
                icon={Images}
                title="No panels yet"
                description={
                  chapter?.rawImageUrl
                    ? 'Chunking runs YOLO panel detection over the raw image. You can correct any box afterwards in the pane on the left.'
                    : 'This chapter has no raw image yet — pull it from the series’ Chapters tab first.'
                }
                action={
                  chapter?.rawImageUrl && (
                    <Button onClick={() => runFromStage('chunk')} disabled={chunking}>
                      {chunking ? (
                        <Loader2 className="mr-2 size-4 animate-spin" />
                      ) : (
                        <Scissors className="mr-2 size-4" />
                      )}
                      Run chunk stage
                    </Button>
                  )
                }
              />
            ) : (
              <div className="columns-1 gap-4 sm:columns-2">
                {panels.map((p) => (
                  <PanelCard
                    key={p.id}
                    panel={p}
                    seriesSlug={slug}
                    chapterNumber={chapterNumber}
                    characters={characters}
                    onDeleted={() => refetchPanels()}
                    onNarrationSaved={async () => {
                      setVideoStale(true)
                      await refetchPanels()
                    }}
                    onFaceAssigned={async () => {
                      setCastStale(true)
                      await Promise.all([refetchPanels(), refetchCharacters()])
                    }}
                  />
                ))}
              </div>
            )}
          </div>
        </section>

        <PipelineSidebar
          chapter={chapter}
          panelsCount={panels.length}
          pipeline={pipeline}
          clearSummary={clearSummary}
          clearRecentChunks={clearRecentChunks}
          onClearSummaryChange={setClearSummary}
          onClearRecentChunksChange={setClearRecentChunks}
          onRunStage={runFromStage}
          onRunFullPipeline={() => pipeline.start()}
          onResetPipeline={resetPipeline}
        />
      </div>
    </>
  )
}

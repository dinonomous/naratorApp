import { useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { Crop, Download, Images, Loader2, PanelLeftClose, PanelLeftOpen, Scissors } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { EmptyState, LoadingState, Skeleton } from '@/components/ui/empty-state'
import { PanelCard } from '@/components/PanelCard'
import { ChapterHeader } from '@/components/chapter/ChapterHeader'
import { PipelineSidebar } from '@/components/chapter/PipelineSidebar'
import { RawImageBboxCanvas } from '@/components/chapter/RawImageBboxCanvas'
import { FaceGroupsSection } from '@/components/chapter/FaceGroupsSection'
import { FramingEditor } from '@/components/chapter/FramingEditor'
import { useChapter } from '@/hooks/useChapter'
import { useChapters } from '@/hooks/useChapters'
import { usePanels } from '@/hooks/usePanels'
import { useCharacters } from '@/hooks/useCharacters'
import { useSeries } from '@/hooks/useSeries'
import { usePipelineRun, type ChapterStage } from '@/hooks/usePipelineRun'
import { useQueryParam } from '@/hooks/useQueryParam'
import { chapterState } from '@/lib/stages'
import { getTrpc } from '@/lib/trpc'

/**
 * Chapter workspace: the raw page with editable panel boxes (while there is
 * correcting to do), the faces waiting for a name (while there are any), the
 * panel gallery with its narration, and the pipeline rail. Each pane scrolls
 * independently — the page never does.
 *
 * The canvas hides itself once chunking has produced panels. It exists to
 * CORRECT panel boxes, which is a job with an end; the toolbar brings it back.
 */
export default function ChapterWorkspacePage() {
  const slug = useQueryParam('slug')
  const chapterParam = useQueryParam('chapter')
  const chapterNumber = chapterParam !== undefined ? Number(chapterParam) : undefined

  const { chapter, loading: chapterLoading, notFound, refetch: refetchChapter } = useChapter(
    slug,
    chapterNumber,
  )
  const { series } = useSeries(slug)
  const { chapters } = useChapters(slug)
  const { panels, loading: panelsLoading, refetch: refetchPanels } = usePanels(chapter?.id)
  const { characters, refetch: refetchCharacters } = useCharacters(slug)

  const [videoStale, setVideoStale] = useState(false)
  // Set when a face is re-tagged: castId/vision already ran with the old names,
  // so what the narrator was told about this chapter is now out of date.
  const [castStale, setCastStale] = useState(false)
  const [clearSummary, setClearSummary] = useState(true)
  const [clearRecentChunks, setClearRecentChunks] = useState(false)
  /** null = follow the default (open until panels exist); a boolean pins it. */
  const [canvasPinned, setCanvasPinned] = useState<boolean | null>(null)
  const [framingOpen, setFramingOpen] = useState(false)
  const [pulling, setPulling] = useState(false)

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

  // The same scrape the series' Chapters tab runs, so a chapter without its
  // image can be pulled from the page the user is already on.
  const pullImage = async () => {
    if (!slug || chapterNumber === undefined || !chapter?.sourceUrl) return
    setPulling(true)
    try {
      await getTrpc().chapters.scrapeAndRegister.mutate({ seriesSlug: slug, chapterNumber, url: chapter.sourceUrl })
      await refetchChapter()
      toast.success(`Pulled chapter ${chapterNumber}`, { description: 'Detect panels next.' })
    } catch (err) {
      toast.error(`Couldn't pull chapter ${chapterNumber}`, {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setPulling(false)
    }
  }

  const resetPipeline = async () => {
    if (!chapter) return
    try {
      await getTrpc().pipeline.reset.mutate({
        chapterId: chapter.id,
        clearSummary,
        clearRecentChunks,
      })
      await Promise.all([refetchChapter(), pipeline.refreshStatus(), refetchPanels()])
      toast.success('Reset — narration, audio and video will run again')
    } catch (err) {
      toast.error('Failed to reset pipeline', { description: String(err) })
    }
  }

  if (!slug || chapterNumber === undefined) return null

  if (chapterLoading && !chapter) {
    return (
      <>
        <div className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-5 w-24" />
        </div>
        <div className="flex min-h-0 flex-1 gap-1.5 p-1.5">
          <div className="flex-1 rounded-xl border p-3">
            <LoadingState shape="cards" count={4} />
          </div>
          <Skeleton className="w-[clamp(260px,24vw,300px)] rounded-xl" />
        </div>
      </>
    )
  }

  if (notFound) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          title={`Chapter ${chapterNumber} not found`}
          description={`No chapter with that number is stored for ${series?.title || slug}.`}
          action={
            <Button asChild>
              <Link href={`/library/series/chapters?slug=${encodeURIComponent(slug)}`}>Back to chapters</Link>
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
  const showCanvas = canvasPinned ?? panels.length === 0
  const state = chapterState(Object.fromEntries(pipeline.stages.map((s) => [s.stage, s.status])), {
    hasImage: Boolean(chapter?.rawImageUrl),
    complete: chapter?.status === 'complete',
  })

  return (
    <>
      <Head>
        <title>{`${series?.title || slug} · Chapter ${chapterNumber} — Narator`}</title>
      </Head>

      <ChapterHeader
        slug={slug}
        seriesTitle={series?.title || slug}
        chapterNumber={chapterNumber}
        chapter={chapter}
        state={state}
        hasPrev={openable.has(chapterNumber - 1)}
        hasNext={openable.has(chapterNumber + 1)}
      />

      <div className="flex min-h-0 flex-1 gap-1.5 overflow-hidden p-1.5">
        {chapter?.rawImageUrl && showCanvas && (
          <aside className="w-[clamp(20rem,26%,32rem)] shrink-0">
            <RawImageBboxCanvas
              imageUrl={chapter.rawImageUrl}
              chapterId={chapter.id}
              panels={panels}
              characters={characters}
              onPanelsChanged={refetchPanels}
            />
          </aside>
        )}

        <FaceGroupsSection
          chapterId={chapter?.id}
          characters={characters}
          onResolved={async () => {
            setCastStale(true)
            await Promise.all([refetchPanels(), refetchCharacters()])
          }}
          onPanelClick={(panelId) =>
            document.getElementById(`panel-${panelId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        />

        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
          <div className="flex h-10 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap border-b px-3">
            <h2 className="section-label mr-2 shrink-0 whitespace-nowrap">Panels {panels.length > 0 && `· ${panels.length}`}</h2>
            {chapter?.rawImageUrl && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setCanvasPinned(!showCanvas)}
                title="The raw page with editable panel boxes"
              >
                {showCanvas ? <PanelLeftClose /> : <PanelLeftOpen />}
                {showCanvas ? 'Hide boxes' : 'Edit boxes'}
              </Button>
            )}
            {panels.length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setFramingOpen(true)}
                title="Draw the video-framing rect inside each panel"
              >
                <Crop />
                Frame for video
              </Button>
            )}
          </div>

          {castStale && (
            <Notice
              message="Character names changed — vision and narration still hold the old names."
              action="Re-run from Cast ID"
              onAction={() => runFromStage('castId')}
            />
          )}
          {videoStale && audioReady && (
            <Notice
              message="Narration changed — the rendered video is out of date."
              action="Re-run video"
              onAction={() => runFromStage('video')}
            />
          )}

          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-3">
            {panelsLoading ? (
              <LoadingState shape="cards" count={4} />
            ) : panels.length === 0 ? (
              <EmptyState
                icon={Images}
                title={chapter?.rawImageUrl ? 'No panels yet' : 'This chapter has no image yet'}
                description={
                  chapter?.rawImageUrl
                    ? 'Chunking finds every panel on the page. You can correct any box afterwards.'
                    : chapter?.sourceUrl
                      ? 'Pull it from its source to start working on it.'
                      : 'It has no source URL. Add it by URL from the series’ Chapters tab.'
                }
                action={
                  chapter?.rawImageUrl ? (
                    <Button onClick={() => runFromStage('chunk')} disabled={chunking}>
                      {chunking ? <Loader2 className="animate-spin" /> : <Scissors />}
                      Detect panels
                    </Button>
                  ) : (
                    chapter?.sourceUrl && (
                      <Button onClick={pullImage} disabled={pulling}>
                        {pulling ? <Loader2 className="animate-spin" /> : <Download />}
                        {pulling ? 'Pulling…' : 'Pull chapter image'}
                      </Button>
                    )
                  )
                }
              />
            ) : (
              <div className="columns-[17rem] gap-3">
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
          onPull={pullImage}
          pulling={pulling}
        />
      </div>

      {framingOpen && (
        <FramingEditor panels={panels} onClose={() => setFramingOpen(false)} onSaved={refetchPanels} />
      )}
    </>
  )
}

/** Something the user changed has made a later stage's output stale. */
function Notice({ message, action, onAction }: { message: string; action: string; onAction: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-3 border-b bg-warning/8 px-3 py-2 text-[12px] font-medium text-warning">
      <span className="min-w-0 flex-1">{message}</span>
      <Button size="sm" variant="secondary" onClick={onAction}>
        {action}
      </Button>
    </div>
  )
}

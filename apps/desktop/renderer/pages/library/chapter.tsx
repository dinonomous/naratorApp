import { useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { Clapperboard, Wand2, X } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { EmptyState, Skeleton } from '@/components/ui/empty-state'
import { PanelCard } from '@/components/chapter/faces/PanelCard'
import { ChapterHeader } from '@/components/chapter/ChapterHeader'
import { PipelineSidebar } from '@/components/chapter/PipelineSidebar'
import { StagePane } from '@/components/chapter/StagePane'
import { TtsView } from '@/components/chapter/views/TtsView'
import { ChunkView } from '@/components/chapter/views/ChunkView'
import { VisionView } from '@/components/chapter/views/VisionView'
import { FaceGroupsSection } from '@/components/chapter/faces/FaceGroupsSection'
import { useFaceModel } from '@/hooks/useFaceModel'
import { LabellingProvider } from '@/components/dev/LabellingContext'
import { NarrationView } from '@/components/chapter/views/NarrationView'
import { EffectsDialog } from '@/components/chapter/EffectsDialog'
import { useChapter } from '@/hooks/useChapter'
import { useChapters } from '@/hooks/useChapters'
import { usePanels } from '@/hooks/usePanels'
import { useCharacters } from '@/hooks/useCharacters'
import { useSeries } from '@/hooks/useSeries'
import { usePipelineRun, type ChapterStage } from '@/hooks/usePipelineRun'
import { useQueryParam } from '@/hooks/useQueryParam'
import { chapterState } from '@/lib/stages'
import { getTrpc } from '@/lib/trpc'
import { cn } from '@/lib/utils'

/** The stages with a view of their own; the rest are only rows in the pipeline. */
const VIEWS = new Set<string>(['chunk', 'castId', 'vision', 'narration', 'tts', 'video'])

/**
 * Chapter workspace: the pipeline, and at most one stage's view beside it.
 *
 * With nothing open the pipeline sits alone in the middle of the page.
 * Clicking a stage that has a view slides the view in from the left and moves
 * the pipeline to the right edge; clicking it again (or the view's close)
 * hands the page back. Which view is open lives in `?stage=`, so it survives
 * a reload and the trip to the video editor and back.
 */
export default function ChapterWorkspacePage() {
  const router = useRouter()
  const slug = useQueryParam('slug')
  const chapterParam = useQueryParam('chapter')
  const stageParam = useQueryParam('stage')
  const view = stageParam && VIEWS.has(stageParam) ? (stageParam as ChapterStage) : null
  const chapterNumber = chapterParam !== undefined ? Number(chapterParam) : undefined

  const { chapter, loading: chapterLoading, notFound, refetch: refetchChapter } = useChapter(slug, chapterNumber)
  const { series } = useSeries(slug)
  const { chapters } = useChapters(slug)
  const { panels, loading: panelsLoading, refetch: refetchPanels } = usePanels(chapter?.id)
  const { characters, refetch: refetchCharacters } = useCharacters(slug)

  const [videoStale, setVideoStale] = useState(false)
  // Set when a face is re-tagged: castId/vision already ran with the old names,
  // so what the narrator was told about this chapter is now out of date.
  const [castStale, setCastStale] = useState(false)
  const [clearSummary, setClearSummary] = useState(true)
  const [pulling, setPulling] = useState(false)
  /** The panel a face group's link points at, shown beside the groups. */
  const [previewPanelId, setPreviewPanelId] = useState<number | null>(null)
  const [effectsOpen, setEffectsOpen] = useState(false)

  // Prev/next chapter keeps this page mounted, so what belongs to one chapter
  // has to be dropped by hand — or chapter 36's notices follow you to 37.
  useEffect(() => {
    setVideoStale(false)
    setCastStale(false)
    setPreviewPanelId(null)
  }, [chapter?.id])

  // Built from location.search, not router.query: under static export the
  // query starts empty, and spreading it would drop slug and chapter.
  const setView = (next: ChapterStage | null) => {
    const params = new URLSearchParams(window.location.search)
    if (next) params.set('stage', next)
    else params.delete('stage')
    void router.replace(`${router.pathname}?${params}`, undefined, { shallow: true })
  }

  const pipeline = usePipelineRun(slug ?? '', chapterNumber ?? 0, {
    onComplete: () => {
      refetchChapter()
      refetchPanels()
      setVideoStale(false)
    },
    onStageDone: (stage) => {
      refetchChapter()
      refetchPanels()
      // castId clusters faces and castResolve names them, so the cast list the
      // open view offers is as stale as the view itself.
      refetchCharacters()
      if (stage === 'video') setVideoStale(false)
      if (stage === 'vision') setCastStale(false)
    },
  })
  // A face-model change leaves this chapter's faces on the old model until its Cast ID is re-run.
  const castStatus = pipeline.stages.find((s) => s.stage === 'castId')?.status
  const { status: faceModel } = useFaceModel(slug, castStatus)
  const oldFaces = chapter ? faceModel?.oldChapters.find((c) => c.chapterId === chapter.id) : undefined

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
      reportError(`Couldn't pull chapter ${chapterNumber}`, err)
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
      })
      await Promise.all([refetchChapter(), pipeline.refreshStatus(), refetchPanels()])
      toast.success('Reset — narration, audio and video will run again')
    } catch (err) {
      reportError('Failed to reset pipeline', err)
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
        <div className="flex min-h-0 flex-1 justify-center p-1.5">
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
  const openable = new Set(chapters.filter((c) => c.hasRawImage).map((c) => c.chapterNumber))
  const audioReady = pipeline.stages.find((s) => s.stage === 'tts')?.status === 'done'
  const state = chapterState(Object.fromEntries(pipeline.stages.map((s) => [s.stage, s.status])), {
    hasImage: Boolean(chapter?.hasRawImage),
    complete: chapter?.status === 'complete',
  })
  const previewPanel = panels.find((p) => p.id === previewPanelId)
  const close = () => setView(null)

  const notices: { message: string; action: string; onAction: () => void }[] = []
  if (castStale) {
    notices.push({
      message: 'Character names changed — vision and narration still hold the old names.',
      action: 'Re-run from Cast ID',
      onAction: () => runFromStage('castId'),
    })
  }
  if (oldFaces) {
    notices.push({
      message: `Faces here are from ${oldFaces.modelLabel}, so matching leaves them out. Re-run Cast ID to re-detect them with ${faceModel?.modelLabel}: this chapter's face names and groups are redone. Cast references and narration text stay.`,
      action: 'Re-run Cast ID',
      onAction: () => runFromStage('castId'),
    })
  }
  if (videoStale && audioReady) {
    notices.push({
      message: 'Narration changed — the rendered video is out of date.',
      action: 'Re-run video',
      onAction: () => runFromStage('video'),
    })
  }

  const renderView = (stage: ChapterStage) => {
    switch (stage) {
      case 'chunk':
        return (
          <ChunkView
            chapter={chapter}
            panels={panels}
            characters={characters}
            onPanelsChanged={refetchPanels}
            onCastRefresh={pipeline.follow}
            onClose={close}
          />
        )
      case 'castId': {
        // castId writes the groups (and the boxes the dev label editors start from); narration's side step names them.
        const castKey = ['castId', 'narration'].map((st) => pipeline.stages.find((s) => s.stage === st)?.status).join('|')
        return (
          <LabellingProvider chapterId={chapter?.id} reloadKey={castKey}>
            <FaceGroupsSection
              chapterId={chapter?.id}
              reloadKey={castKey}
              characters={characters}
              panels={panels}
              onResolved={async () => {
                setCastStale(true)
                await Promise.all([refetchPanels(), refetchCharacters()])
              }}
              onPanelClick={setPreviewPanelId}
              activePanelId={previewPanelId}
              onClose={close}
              aside={
                previewPanel && (
                  <aside
                    key={previewPanel.id}
                    className="custom-scrollbar w-[clamp(18rem,34%,30rem)] shrink-0 overflow-y-auto border-l p-3 animate-in fade-in duration-200"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <h3 className="section-label">Panel {previewPanel.panelIndex}</h3>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7"
                        onClick={() => setPreviewPanelId(null)}
                        aria-label="Close panel"
                      >
                        <X />
                      </Button>
                    </div>
                    <PanelCard
                      key={previewPanel.id}
                      panel={previewPanel}
                      characters={characters}
                      onDeleted={() => {
                        setPreviewPanelId(null)
                        refetchPanels()
                      }}
                      onFaceAssigned={async () => {
                        setCastStale(true)
                        await Promise.all([refetchPanels(), refetchCharacters()])
                      }}
                    />
                  </aside>
                )
              }
            />
          </LabellingProvider>
        )
      }
      case 'vision':
        return <VisionView panels={panels} onClose={close} />
      case 'narration':
        return (
          <NarrationView
            seriesSlug={slug}
            chapterNumber={chapterNumber}
            summary={chapter?.summary}
            panels={panels}
            onNarrationSaved={async () => {
              setVideoStale(true)
              await refetchPanels()
            }}
            onClose={close}
          />
        )
      case 'tts':
        return (
          <TtsView
            chapterId={chapter?.id}
            seriesSlug={slug}
            reloadKey={pipeline.stages.find((s) => s.stage === 'tts')?.status ?? ''}
            running={pipeline.running}
            onRevoice={() => runFromStage('tts')}
            onClose={close}
          />
        )
      case 'video':
        return (
          <StagePane
            stage="video"
            onClose={close}
            toolbar={
              <Button size="sm" variant="secondary" onClick={() => setEffectsOpen(true)}>
                <Wand2 />
                Effects
              </Button>
            }
          >
            {chapter?.videoUrl ? (
              <div className="flex min-h-0 flex-1 items-center justify-center p-4">
                <video src={chapter.videoUrl} controls preload="metadata" className="max-h-full max-w-full rounded-lg bg-black" />
              </div>
            ) : (
              <EmptyState
                icon={Clapperboard}
                title="No video yet"
                description="The chapter video is rendered once every line has been voiced."
                className="m-3 flex-1"
              />
            )}
            {chapter && (
              <EffectsDialog open={effectsOpen} onOpenChange={setEffectsOpen} chapter={chapter} panels={panels} onApplied={refetchPanels} />
            )}
          </StagePane>
        )
      default:
        return null
    }
  }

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

      {/* Three columns: the view, the pipeline, and a spacer. With no view the
          spacer grows as much as the view's column, which centres the
          pipeline; opening one collapses the spacer, and the flex-grow
          transition slides the pipeline to the right edge. */}
      <div className="flex min-h-0 flex-1 gap-1.5 overflow-hidden p-1.5">
        <div className="min-w-0 flex-1 basis-0">
          {view && (
            <div key={view} className="h-full animate-in fade-in slide-in-from-left-8 duration-300">
              {/* Every view reads panels; without this they'd flash "nothing yet". */}
              {panelsLoading && panels.length === 0 ? <Skeleton className="h-full rounded-xl" /> : renderView(view)}
            </div>
          )}
        </div>

        <PipelineSidebar
          chapter={chapter}
          panelsCount={panels.length}
          pipeline={pipeline}
          clearSummary={clearSummary}
          onClearSummaryChange={setClearSummary}
          onRunStage={runFromStage}
          onRunFullPipeline={() => pipeline.start()}
          onResetPipeline={resetPipeline}
          onPull={pullImage}
          pulling={pulling}
          selected={view}
          onSelect={{
            canSelect: (stage) => VIEWS.has(stage),
            select: (stage) => setView(stage === view ? null : stage),
          }}
          notices={notices}
          stageNotes={oldFaces ? { castId: 'Old face model' } : undefined}
          wide={!view}
        />

        <div aria-hidden="true" className={cn('-ml-1.5 basis-0 transition-[flex-grow] duration-300 ease-out', view ? 'grow-0' : 'grow')} />
      </div>
    </>
  )
}

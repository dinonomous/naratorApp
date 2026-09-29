import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { ArrowLeft, FolderOpen, Images, LayoutGrid, Loader2, SlidersHorizontal, SquareStack } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AudioLayerInspector, EditorInspector } from '@/components/editor/EditorInspector'
import { AssetBin } from '@/components/editor/AssetBin'
import { EditorTimeline, formatTime, timelineHeight } from '@/components/editor/EditorTimeline'
import { ProgramMonitor, type MonitorClip } from '@/components/editor/ProgramMonitor'
import { usePlayback, type PlaybackLayer } from '@/components/editor/usePlayback'
import { RawImageBboxCanvas, type RawFace } from '@/components/chapter/RawImageBboxCanvas'
import { useChapter } from '@/hooks/useChapter'
import { useSeries } from '@/hooks/useSeries'
import { useCharacters } from '@/hooks/useCharacters'
import { useAssets } from '@/hooks/useAssets'
import { useAudioLayers } from '@/hooks/useAudioLayers'
import { useMusicTracks } from '@/hooks/useMusicTracks'
import { usePanels } from '@/hooks/usePanels'
import { useQueryParam } from '@/hooks/useQueryParam'
import { cn } from '@/lib/utils'
import { getTrpc } from '@/lib/trpc'
import { planClips } from '~/features/video/clipPlan'
import { mixDuration } from '~/features/video/audioMix'

/** The bin shows the user's own material only, and enough of it to scroll. */
const BIN_QUERY = { origin: 'import' as const, limit: 200 }

const TABS = [
  { id: 'canvas' as const, label: 'Chapter', icon: SquareStack },
  { id: 'bin' as const, label: 'Assets', icon: FolderOpen },
  { id: 'panel' as const, label: 'Inspector', icon: SlidersHorizontal },
]

/**
 * Video-editor workspace: chapter canvas / bin / inspector as tabs, a program
 * monitor, a timeline. The playhead is the only selection.
 *
 * The clip list is the RENDER's (`planClips`, shared with the video stage), not
 * "every panel" — a panel narration cut has no screen time in the export.
 */
export default function EditorPage() {
  const slug = useQueryParam('slug')
  const chapterParam = useQueryParam('chapter')
  const chapterNumber = chapterParam !== undefined ? Number(chapterParam) : undefined

  const { chapter, loading: chapterLoading } = useChapter(slug, chapterNumber)
  const { series } = useSeries(slug)
  const { panels, refetch: refetchPanels } = usePanels(chapter?.id)
  const { characters, refetch: refetchCharacters } = useCharacters(slug)
  const { layers: layerRows, refetch: refetchLayers, patch: patchLayer, remove: removeLayer } =
    useAudioLayers(chapter?.id)
  // Only what the user imported. Global — import once, use in any chapter.
  const { items: importedAssets, loading: assetsLoading, refetch: refetchAssets } = useAssets(BIN_QUERY)
  // Which of those imports are music, and for which moods.
  const { byAsset: musicByAsset, tag, untag } = useMusicTracks()
  const musicTags = useMemo(
    () =>
      new Map(
        [...musicByAsset].map(([assetId, rows]) => [
          assetId,
          {
            emotions: rows.map((r) => r.emotion),
            // Per FILE: any tag row of it carries the same measurement.
            loudnessLufs: rows[0]?.loudnessLufs ?? null,
            energy: rows[0]?.energy ?? null,
            bedGain: rows[0]?.bedGain ?? 0,
          },
        ]),
      ),
    [musicByAsset],
  )
  const [pxPerSec, setPxPerSec] = useState(32)
  const [tab, setTab] = useState<'canvas' | 'bin' | 'panel'>('canvas')
  const [selectedLayerId, setSelectedLayerId] = useState<number | null>(null)
  const [scoring, setScoring] = useState(false)

  // One plan, produced by the render's own module: durations are pause + audio,
  // ordering and pan direction are the render's, and cut panels are cut.
  const { clips, excluded, total } = useMemo(() => {
    const plan = planClips(
      panels.map((p) => ({
        panelId: p.id,
        panelIndex: p.panelIndex,
        narration: p.narration,
        emotion: p.emotion,
        audioDurationSeconds: p.durationSeconds,
        appliedPause: p.appliedPause,
        hasBbox: p.bboxX1 !== null && p.bboxY1 !== null && p.bboxX2 !== null && p.bboxY2 !== null,
        effect: p.videoEffect,
      })),
    )
    const byId = new Map(panels.map((p) => [p.id, p]))
    const monitorClips: MonitorClip[] = plan.clips.map((c) => {
      const panel = byId.get(c.panelId)!
      return {
        ...c,
        audioUrl: panel.audioUrl,
        // The render crops the video-framing rect, not the full panel (see
        // video.ts's `panelCropRaw(vp.panel, { framed: true })`) — the monitor
        // has to draw the same pixels or it lies about what gets exported.
        imageUrl: panel.framedImageUrl,
        narration: panel.narration,
        panelWidth: panel.framedWidth,
        panelHeight: panel.framedHeight,
      }
    })
    return { clips: monitorClips, excluded: plan.excluded, total: plan.totalDuration }
  }, [panels])

  // A layer may outlast the picture: the timeline shows it, the export trims it.
  const layers = useMemo<PlaybackLayer[]>(
    () =>
      layerRows.map((l) => ({
        id: l.id,
        start: l.startSeconds,
        duration: l.durationSeconds,
        length: l.clipSeconds,
        offset: l.sourceOffsetSeconds,
        loopSeconds: l.loopSeconds,
        fade: l.fadeSeconds,
        gain: l.gain,
        track: l.track,
        label: l.label,
        musicEmotion: l.musicEmotion,
        url: l.url,
      })),
    [layerRows],
  )
  const timelineTotal = mixDuration(total, layers)

  const { playhead, playing, currentIndex, current, seek, toggle, step } = usePlayback(
    clips,
    timelineTotal,
    layers,
  )
  const selectedLayer = layerRows.find((l) => l.id === selectedLayerId) ?? null

  /** Places a bin item on the timeline: `where` from a drop, else the playhead. */
  const addSound = async (assetId: string, where?: { startSeconds: number; track: number }) => {
    if (!chapter) return
    try {
      const layer = await getTrpc().video.audioLayers.addExisting.mutate({
        chapterId: chapter.id,
        assetId,
        startSeconds: where?.startSeconds ?? playhead,
        track: where?.track ?? 0,
      })
      await refetchLayers()
      setSelectedLayerId(layer.id)
      setTab('panel')
    } catch (err) {
      toast.error('Could not add that sound', { description: String(err) })
    }
  }
  /** Replaces the previous score, leaves hand-placed sounds alone. */
  const scoreMusic = async () => {
    if (!chapter) return
    setScoring(true)
    try {
      const { placed, replaced, tagged } = await getTrpc().music.score.mutate({ chapterId: chapter.id })
      await refetchLayers()
      if (tagged === 0) {
        toast.info('No music tagged yet', {
          description: 'Tag an imported track with a mood in the Assets tab, then score.',
        })
      } else if (placed.length === 0) {
        toast.info('Nothing to score', { description: 'No stretch of this chapter matched a tagged mood.' })
      } else {
        toast.success(`Scored ${placed.length} cue${placed.length === 1 ? '' : 's'}`, {
          description: replaced > 0 ? `Replaced the previous ${replaced}.` : undefined,
        })
      }
    } catch (err) {
      toast.error('Could not score the chapter', { description: String(err) })
    } finally {
      setScoring(false)
    }
  }

  const clearMusic = async () => {
    if (!chapter) return
    try {
      const { removed } = await getTrpc().music.clear.mutate({ chapterId: chapter.id })
      setSelectedLayerId(null)
      await refetchLayers()
      toast.success(`Removed ${removed} music cue${removed === 1 ? '' : 's'}`)
    } catch (err) {
      toast.error('Could not clear the music', { description: String(err) })
    }
  }

  const currentPanel = panels.find((p) => p.id === current?.panelId) ?? null

  // Face boxes are stored in each panel crop's own pixel space; the raw-image
  // canvas draws in full-image pixels, so shift each one by its panel's origin.
  const faces = useMemo<RawFace[]>(
    () =>
      panels.flatMap((p) =>
        p.faces.map((f) => ({
          ...f,
          x1: (p.bboxX1 ?? 0) + f.x1,
          y1: (p.bboxY1 ?? 0) + f.y1,
          x2: (p.bboxX1 ?? 0) + f.x2,
          y2: (p.bboxY1 ?? 0) + f.y2,
          panelId: p.id,
          panelIndex: p.panelIndex,
        })),
      ),
    [panels],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.code === 'Space') {
        e.preventDefault()
        toggle()
      } else if (e.code === 'ArrowLeft') step(-1)
      else if (e.code === 'ArrowRight') step(1)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  if (!slug || chapterNumber === undefined) return null
  if (chapterLoading && !chapter) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <>
      <Head>
        <title>{`${series?.title || slug} · Chapter ${chapterNumber} — Editor`}</title>
      </Head>

      {/* Always ink, whatever the app theme: a screening room, where the
          picture is judged against dark rather than against white paper. */}
      <div className="dark flex min-h-0 flex-1 flex-col bg-background text-foreground">
        <header className="flex h-12 shrink-0 items-center gap-2.5 border-b px-4">
          <Link
            href={`/library/chapter?slug=${encodeURIComponent(slug)}&chapter=${chapterNumber}`}
            className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4 shrink-0" />
            <span className="max-w-[16rem] truncate">{series?.title || slug}</span>
          </Link>
          <span className="text-faint">/</span>
          <h1 className="title-serif text-[18px]">Chapter {chapterNumber}</h1>
          <Badge variant="secondary">{clips.length} clips</Badge>
          <span className="font-mono text-[12px] text-muted-foreground">{formatTime(total)}</span>
          {excluded.length > 0 && (
            <span
              className="text-[12px] text-muted-foreground"
              title={excluded
                .map((e) => `panel ${e.panelIndex}: ${e.reason === 'no-bbox' ? 'no bbox' : 'no narration'}`)
                .join('\n')}
            >
              {excluded.length} panel{excluded.length === 1 ? '' : 's'} excluded
            </span>
          )}

          <div className="ml-auto flex items-center gap-1">
            <Button variant="secondary" size="sm" asChild>
              <Link href={`/library/chapter?slug=${encodeURIComponent(slug)}&chapter=${chapterNumber}`}>
                <LayoutGrid />
                Panel view
              </Link>
            </Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1">
          {/* Left column: two full-height tabs over the same chapter. Both stay
              mounted — switching away from the canvas must not throw away
              unsaved bbox edits, nor the inspector's narration draft. */}
          <div className="flex w-[clamp(20rem,30%,34rem)] shrink-0 flex-col border-r">
            <div className="flex shrink-0 gap-1 border-b px-2 py-1.5">
              {TABS.map((t) => (
                <Button key={t.id} size="sm" variant={tab === t.id ? 'secondary' : 'ghost'} onClick={() => setTab(t.id)}>
                  <t.icon />
                  {t.label}
                </Button>
              ))}
            </div>

            <div className="min-h-0 flex-1 p-2">
              <div className={cn('h-full', tab !== 'canvas' && 'hidden')}>
                {chapter?.rawImageUrl ? (
                  <RawImageBboxCanvas
                    imageUrl={chapter.rawImageUrl}
                    chapterId={chapter.id}
                    panels={panels}
                    characters={characters}
                    faces={faces}
                    activePanelId={current?.panelId ?? null}
                    arrowNudge={false}
                    onPanelsChanged={refetchPanels}
                    onFaceAssigned={async () => {
                      await Promise.all([refetchPanels(), refetchCharacters()])
                    }}
                    onSelectPanel={(panelId) => {
                      // An excluded panel has no clip and so no position on the
                      // timeline — show it in the Panel tab instead of moving
                      // the playhead somewhere it doesn't belong.
                      setSelectedLayerId(null)
                      const clip = clips.find((c) => c.panelId === panelId)
                      if (clip) seek(clip.start)
                      else if (excluded.some((e) => e.panelId === panelId)) setTab('panel')
                    }}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center rounded-lg border bg-card p-4 text-center text-xs text-muted-foreground">
                    <span>
                      <Images className="mx-auto mb-2 size-5" />
                      No raw image for this chapter yet.
                    </span>
                  </div>
                )}
              </div>

              <div className={cn('h-full', tab !== 'bin' && 'hidden')}>
                <AssetBin
                  assets={importedAssets}
                  loading={assetsLoading}
                  musicByAsset={musicTags}
                  onImport={async () => {
                    const added = await getTrpc().files.pick.mutate()
                    if (added.length > 0) await refetchAssets()
                  }}
                  onPlace={(asset) => addSound(asset.id)}
                  onTag={async (assetId, emotion) => {
                    try {
                      await tag(assetId, emotion)
                    } catch (err) {
                      toast.error('Could not tag that track', { description: String(err) })
                    }
                  }}
                  onUntag={async (assetId, emotion) => {
                    await untag(assetId, emotion)
                  }}
                />
              </div>

              <div className={cn('h-full', tab !== 'panel' && 'hidden')}>
                {selectedLayer ? (
                  <AudioLayerInspector
                    layer={selectedLayer}
                    onChange={(values) => patchLayer(selectedLayer.id, values)}
                    onRemove={async () => {
                      await removeLayer(selectedLayer.id)
                      setSelectedLayerId(null)
                    }}
                  />
                ) : (
                  <EditorInspector
                    panel={currentPanel}
                    seriesSlug={slug}
                    chapterNumber={chapterNumber}
                    onNarrationSaved={refetchPanels}
                  />
                )}
              </div>
            </div>
          </div>

          {/* Right column: monitor over timeline, so the tabs keep full height. */}
          <div className="flex min-w-0 flex-1 flex-col">
            <ProgramMonitor
              clips={clips}
              currentIndex={currentIndex}
              playhead={playhead}
              playing={playing}
              videoUrl={chapter?.videoUrl ?? null}
            />

            <div className="shrink-0" style={{ height: timelineHeight(layers) }}>
              <EditorTimeline
                clips={clips}
                layers={layers}
                total={timelineTotal}
                playhead={playhead}
                playing={playing}
                pxPerSec={pxPerSec}
                onSeek={seek}
                onTogglePlay={toggle}
                onStep={step}
                onZoom={setPxPerSec}
                selectedLayerId={selectedLayerId}
                onSelectLayer={(id) => {
                  setSelectedLayerId(id)
                  if (id !== null) setTab('panel')
                }}
                onMoveLayer={(id, startSeconds, track) => patchLayer(id, { startSeconds, track })}
                onDropAsset={(assetId, startSeconds, track) => addSound(assetId, { startSeconds, track })}
                onScoreMusic={scoreMusic}
                onClearMusic={clearMusic}
                scoring={scoring}
              />
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

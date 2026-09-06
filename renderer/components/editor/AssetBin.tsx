import { useState } from 'react'
import Link from 'next/link'
import { FileQuestion, FolderOpen, Image as ImageIcon, Loader2, Music, Upload, Video } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn, formatBytes } from '@/lib/utils'
import { EMOTIONS, type PacingEmotion } from '~/features/narration/pacing.config'
import type { LibraryAsset } from '@/hooks/useAssets'

/** What a bin item carries while being dragged onto the timeline. */
export const ASSET_DRAG_TYPE = 'application/x-narator-asset'

const ICON = {
  image: ImageIcon,
  audio: Music,
  video: Video,
  file: FileQuestion,
} as const


/**
 * The project bin: `origin: 'import'` only — chapter renders and cast crops
 * would bury the handful of files someone wants to place, and live on the
 * Assets page instead. Imports belong to the app, so the bin is the same in
 * every chapter. It is also where music is stocked: tagging a sound with a mood
 * is what promotes it to a bed the scorer may choose.
 */
export function AssetBin({
  assets,
  loading,
  musicByAsset,
  onImport,
  onPlace,
  onTag,
  onUntag,
}: {
  assets: LibraryAsset[]
  loading: boolean
  /** What the music library knows about each audio asset, keyed by asset id. */
  musicByAsset: Map<string, BinMusicInfo>
  onImport: () => void | Promise<void>
  /** Double-click / button placement, for when dragging is awkward. */
  onPlace: (asset: LibraryAsset) => void
  onTag: (assetId: string, emotion: PacingEmotion) => void | Promise<void>
  onUntag: (assetId: string, emotion: PacingEmotion) => void | Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState(false)

  const q = query.trim().toLowerCase()
  const shown = q
    ? assets.filter((a) => (a.originalName ?? '').toLowerCase().includes(q))
    : assets

  const runImport = async () => {
    setImporting(true)
    try {
      await onImport()
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border bg-card">
      <div className="flex shrink-0 items-center gap-1.5 border-b bg-muted/30 px-2 py-1.5">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search imported media"
          className="h-7 text-xs"
        />
        <Button
          size="icon"
          variant="ghost"
          className="size-7 shrink-0 text-muted-foreground"
          title="Import media"
          onClick={runImport}
          disabled={importing}
        >
          {importing ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar p-1.5">
        {loading && assets.length === 0 ? (
          <div className="flex justify-center py-8">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : shown.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {assets.length === 0 ? (
              <>
                Nothing imported yet. Bring in music or a video and it will be here for every
                chapter.
                <Button size="sm" variant="outline" className="mt-3 w-full text-xs" onClick={runImport}>
                  <Upload className="size-3.5" />
                  Import media
                </Button>
              </>
            ) : (
              'No match.'
            )}
          </div>
        ) : (
          shown.map((asset) => {
            const Icon = ICON[asset.kind]
            const draggable = asset.kind === 'audio'
            return (
              <div
                key={asset.id}
                draggable={draggable}
                onDragStart={(e) => {
                  e.dataTransfer.setData(ASSET_DRAG_TYPE, asset.id)
                  e.dataTransfer.effectAllowed = 'copy'
                }}
                onDoubleClick={() => draggable && onPlace(asset)}
                title={
                  draggable
                    ? `${asset.originalName ?? asset.id} — drag onto a sound track, or double-click to place at the playhead`
                    : `${asset.originalName ?? asset.id} — video layers aren't on the timeline yet; use this for the series' end credits`
                }
                className={cn(
                  'mb-1 rounded border',
                  draggable
                    ? 'cursor-grab border-border bg-background/40 hover:bg-accent/50 active:cursor-grabbing'
                    : 'border-dashed border-border/60 opacity-70',
                )}
              >
                <div className="flex items-center gap-2 px-2 py-1.5">
                  {asset.thumbUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={asset.thumbUrl} alt="" className="size-8 shrink-0 rounded object-cover" loading="lazy" />
                  ) : (
                    <span className="flex size-8 shrink-0 items-center justify-center rounded bg-muted/40">
                      <Icon className={cn('size-3.5', asset.kind === 'audio' ? 'text-info' : 'text-muted-foreground')} />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs">{asset.originalName ?? asset.id}</span>
                    <span className="block font-mono text-[10px] text-muted-foreground">
                      {asset.kind} · {formatBytes(asset.size)}
                    </span>
                  </span>
                </div>
                {asset.kind === 'audio' && (
                  <MusicTags
                    info={musicByAsset.get(asset.id)}
                    onTag={(emotion) => onTag(asset.id, emotion)}
                    onUntag={(emotion) => onUntag(asset.id, emotion)}
                  />
                )}
              </div>
            )
          })
        )}
      </div>

      <div className="shrink-0 border-t px-2 py-1.5">
        <Link
          href="/assets"
          className="flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <FolderOpen className="size-3" />
          Manage everything in Assets
        </Link>
      </div>
    </div>
  )
}

/** What the bin shows about a tagged track: its moods and what was measured. */
export interface BinMusicInfo {
  emotions: string[]
  /** Integrated loudness, or null when the file hasn't been measured. */
  loudnessLufs: number | null
  /** 0-1 busyness, matched against a run's narration intensity when scoring. */
  energy: number | null
  /** The level a bed of this track actually plays at — derived from its loudness. */
  bedGain: number
}

/**
 * The moods this track scores. Untagged is an SFX you place by hand.
 * `stopPropagation` because the row is draggable — without it, reaching for the
 * dropdown starts a drag.
 */
function MusicTags({
  info,
  onTag,
  onUntag,
}: {
  info: BinMusicInfo | undefined
  onTag: (emotion: PacingEmotion) => void | Promise<void>
  onUntag: (emotion: PacingEmotion) => void | Promise<void>
}) {
  const tags = info?.emotions ?? []
  const untagged = EMOTIONS.filter((e) => !tags.includes(e))

  return (
    <div
      draggable={false}
      onPointerDown={(e) => e.stopPropagation()}
      onDragStart={(e) => e.preventDefault()}
      className="flex flex-wrap items-center gap-1 border-t border-border/60 px-2 py-1"
    >
      <Music className="size-3 shrink-0 text-muted-foreground" />
      {tags.length === 0 && <span className="text-[10px] text-muted-foreground">sfx</span>}
      {tags.map((emotion) => (
        <button
          key={emotion}
          onClick={() => onUntag(emotion as PacingEmotion)}
          title={`Stop scoring ${emotion} with this track`}
          className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary hover:bg-destructive/20 hover:text-destructive"
        >
          {emotion} ×
        </button>
      ))}
      {info && info.loudnessLufs !== null && (
        // The answer to "why is this bed quieter than that one".
        <span
          className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground"
          title={`Measured ${info.loudnessLufs.toFixed(1)} LUFS -> plays at gain ${info.bedGain.toFixed(3)}${
            info.energy !== null ? ` - energy ${info.energy.toFixed(2)}` : ''
          }`}
        >
          {info.loudnessLufs.toFixed(1)} LUFS
        </span>
      )}
      {untagged.length > 0 && (
        <select
          value=""
          onChange={(e) => e.target.value && onTag(e.target.value as PacingEmotion)}
          title="Score a mood with this track"
          className="h-5 rounded border bg-background px-1 text-[10px] text-muted-foreground"
        >
          <option value="">+ mood</option>
          {untagged.map((emotion) => (
            <option key={emotion} value={emotion}>
              {emotion}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import {
  Download,
  FileQuestion,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Music,
  Search,
  Trash2,
  Upload,
  Video,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/ui/empty-state'
import { PageBody, PageHeader } from '@/components/layout/Page'
import { Pager } from '@/components/ui/pager'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useAssets, type LibraryAsset } from '@/hooks/useAssets'
import { getTrpc } from '@/lib/trpc'
import { cn, formatBytes } from '@/lib/utils'

type Kind = LibraryAsset['kind']

const KIND_ICON: Record<Kind, LucideIcon> = {
  image: ImageIcon,
  audio: Music,
  video: Video,
  file: FileQuestion,
}

const KIND_FILTERS: Array<{ id: Kind | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Images' },
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Video' },
  { id: 'file', label: 'Other' },
]


/**
 * Every file the app has on disk, in one place: what it is, how big, and what
 * still points at it.
 *
 * The distinction that matters here is `origin`. A *generated* file is pipeline
 * output owned by whatever row references it, and the startup sweep reclaims it
 * once nothing does. An *imported* file is the user's — music, a raw strip, an
 * end-credits loop — and survives having no references, which is what lets this
 * be a library you can stock in advance rather than a list of leftovers.
 */
const PAGE_SIZE = 40

export default function AssetsPage() {
  const [kind, setKind] = useState<Kind | 'all'>('all')
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [unusedOnly, setUnusedOnly] = useState(false)
  const [page, setPage] = useState(0)
  const [importing, setImporting] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<LibraryAsset | null>(null)

  // One query per pause in typing, not per keystroke.
  useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), 250)
    return () => clearTimeout(id)
  }, [query])

  // Any filter change invalidates the page number — page 4 of "all" is not
  // page 4 of "audio".
  useEffect(() => setPage(0), [kind, debounced, unusedOnly])

  const params = useMemo(
    () => ({
      kind: kind === 'all' ? undefined : kind,
      search: debounced || undefined,
      unusedOnly: unusedOnly || undefined,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    }),
    [kind, debounced, unusedOnly, page],
  )

  const { items: shown, total, totals, loading, refetch } = useAssets(params)

  const importFiles = async () => {
    setImporting(true)
    try {
      const added = await getTrpc().files.pick.mutate()
      if (added.length === 0) return
      await refetch()
      toast.success(`Imported ${added.length} file${added.length === 1 ? '' : 's'}`)
    } catch (err) {
      toast.error('Import failed', { description: String(err) })
    } finally {
      setImporting(false)
    }
  }

  const remove = async (asset: LibraryAsset) => {
    try {
      await getTrpc().files.remove.mutate({ assetId: asset.id })
      await refetch()
      toast.success(`Deleted ${asset.originalName ?? 'file'}`)
    } catch (err) {
      toast.error('Could not delete', { description: String(err) })
    }
  }

  return (
    <>
      <Head>
        <title>Assets — naratorApp</title>
      </Head>

      <PageHeader
        title="Assets"
        description={`${totals.count} file${totals.count === 1 ? '' : 's'} · ${formatBytes(totals.bytes)} on disk · ${totals.imported} imported · ${totals.unused} unused`}
        actions={
          <Button onClick={importFiles} disabled={importing}>
            {importing ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
            Import
          </Button>
        }
      />

      <PageBody width="wide">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-md border bg-background/60 p-0.5">
            {KIND_FILTERS.map((f) => (
              <Button
                key={f.id}
                size="sm"
                variant="ghost"
                aria-pressed={kind === f.id}
                onClick={() => setKind(f.id)}
                className={cn('h-7 px-2.5 text-xs text-muted-foreground', kind === f.id && 'bg-primary/15 text-foreground')}
              >
                {f.label}
              </Button>
            ))}
          </div>

          <Button
            size="sm"
            variant={unusedOnly ? 'secondary' : 'ghost'}
            className="h-8 text-xs"
            onClick={() => setUnusedOnly((v) => !v)}
            title="Files nothing points at — safe to delete, and never swept if you imported them"
          >
            Unused only
          </Button>

          <div className="relative ml-auto w-64">
            <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by name"
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>

        {loading ? (
          <div className="flex justify-center py-12">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : shown.length === 0 ? (
          <EmptyState
            icon={FolderOpen}
            title={totals.count === 0 ? 'Nothing stored yet' : 'No files match'}
            description={
              totals.count === 0
                ? 'Import music, sound effects or artwork here, then place it from a chapter’s editor.'
                : 'Try a different filter or search.'
            }
            action={
              totals.count === 0 && (
                <Button onClick={importFiles} disabled={importing}>
                  <Upload className="size-4" />
                  Import files
                </Button>
              )
            }
          />
        ) : (
          <>
          <div className="overflow-hidden rounded-lg border">
            {shown.map((asset, i) => (
              <AssetRow
                key={asset.id}
                asset={asset}
                first={i === 0}
                onDelete={() => (asset.uses.length > 0 ? setPendingDelete(asset) : remove(asset))}
                onReveal={() => getTrpc().files.reveal.mutate(asset.id)}
                onSaveAs={async () => {
                  const res = await getTrpc().files.saveAs.mutate({
                    assetId: asset.id,
                    suggestedName: asset.originalName ?? undefined,
                  })
                  if (res.saved) toast.success('Saved', { description: res.path })
                }}
              />
            ))}
          </div>

          <Pager page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} />

          </>
        )}
      </PageBody>

      {/* Deleting something still referenced would leave a dangling FK and fail
          that chapter's next render, so it needs a deliberate confirmation. */}
      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {pendingDelete?.originalName ?? 'this file'}?</AlertDialogTitle>
            <AlertDialogDescription>
              It is still used by {pendingDelete?.uses.map((u) => u.label).join(', ')}. Detach it there
              first — deleting it now leaves that reference pointing at nothing, and the next render
              of it will fail.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                const target = pendingDelete
                setPendingDelete(null)
                if (!target) return
                try {
                  await getTrpc().files.remove.mutate({ assetId: target.id, force: true })
                  await refetch()
                  toast.success('Deleted')
                } catch (err) {
                  toast.error('Could not delete', { description: String(err) })
                }
              }}
            >
              Delete anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function AssetRow({
  asset,
  first,
  onDelete,
  onReveal,
  onSaveAs,
}: {
  asset: LibraryAsset
  first: boolean
  onDelete: () => void
  onReveal: () => void
  onSaveAs: () => void
}) {
  const Icon = KIND_ICON[asset.kind]
  const [playing, setPlaying] = useState(false)

  return (
    <div className={cn('flex items-center gap-3 bg-card px-3 py-2', !first && 'border-t')}>
      <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/30">
        {asset.thumbUrl ? (
          // A cached 96px downscale, never the original — see assetThumbUrl.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={asset.thumbUrl} alt="" className="size-full object-cover" loading="lazy" />
        ) : (
          <Icon className="size-4 text-muted-foreground" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm" data-selectable>
            {asset.originalName ?? asset.id}
          </span>
          {asset.origin === 'import' ? (
            <Badge variant="info">imported</Badge>
          ) : (
            <Badge variant="outline">generated</Badge>
          )}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <span className="font-mono">{formatBytes(asset.size)}</span>
          <span>·</span>
          <span className="font-mono">{asset.mime}</span>
          {asset.uses.length === 0 ? (
            <Badge variant="warning">unused</Badge>
          ) : (
            asset.uses.map((use, i) =>
              use.seriesSlug ? (
                <Link
                  key={i}
                  href={
                    use.chapterNumber !== undefined
                      ? `/library/editor?slug=${encodeURIComponent(use.seriesSlug)}&chapter=${use.chapterNumber}`
                      : `/library/series?slug=${encodeURIComponent(use.seriesSlug)}`
                  }
                >
                  <Badge variant="secondary" className="hover:bg-accent">
                    {use.label}
                  </Badge>
                </Link>
              ) : (
                <Badge key={i} variant="secondary">
                  {use.label}
                </Badge>
              ),
            )
          )}
        </div>
      </div>

      {asset.kind === 'audio' &&
        (playing ? (
          // eslint-disable-next-line jsx-a11y/media-has-caption
          <audio src={asset.url} controls autoPlay className="h-8 w-56 shrink-0" />
        ) : (
          // Mounted only when asked for: a page of media elements is most of
          // what made this list heavy.
          <Button size="sm" variant="ghost" className="h-8 shrink-0 text-xs" onClick={() => setPlaying(true)}>
            <Music className="size-3.5" />
            Play
          </Button>
        ))}

      <div className="flex shrink-0 items-center gap-1">
        <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" title="Save a copy" onClick={onSaveAs}>
          <Download className="size-3.5" />
        </Button>
        <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" title="Show in folder" onClick={onReveal}>
          <FolderOpen className="size-3.5" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
          title="Delete"
          onClick={onDelete}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

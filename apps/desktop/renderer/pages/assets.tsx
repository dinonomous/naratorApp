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
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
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
        <title>Assets — Narator</title>
      </Head>

      <PageHeader
        title="Assets"
        description={`${totals.count} file${totals.count === 1 ? '' : 's'} · ${formatBytes(totals.bytes)} on disk · ${totals.imported} imported · ${totals.unused} unused`}
        actions={
          <Button onClick={importFiles} disabled={importing}>
            {importing ? <Loader2 className="animate-spin" /> : <Upload />}
            Import files
          </Button>
        }
      />

      <PageBody width="wide">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-full bg-fill p-0.5" role="group" aria-label="File type">
            {KIND_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={kind === f.id}
                onClick={() => setKind(f.id)}
                className={cn(
                  'h-7 rounded-full px-3 text-[12px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
                  kind === f.id ? 'bg-card text-primary shadow-sm' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {f.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-pressed={unusedOnly}
            onClick={() => setUnusedOnly((v) => !v)}
            title="Files nothing points at — safe to delete, and never swept if you imported them"
            className={cn(
              'h-8 rounded-full border px-3 text-[12px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
              unusedOnly ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            Unused only
          </button>

          <div className="relative ml-auto w-64">
            <Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name" className="pl-8" />
          </div>
        </div>

        {loading ? (
          <LoadingState />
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
            <div className="overflow-hidden rounded-xl border">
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
              It is still used by {pendingDelete?.uses.map((u) => u.label).join(', ')}. Detach it there first — deleting it now leaves that
              reference pointing at nothing, and the next render of it will fail.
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

  // What the file IS reads better than its stored name, which for anything
  // the pipeline made is a UUID.
  const title = asset.uses.length === 1 ? asset.uses[0].label : (asset.originalName ?? asset.id)
  const showName = asset.uses.length === 1 && asset.originalName

  return (
    <div className={cn('group flex items-center gap-3 bg-card px-3 py-2 transition-colors hover:bg-fill/40', !first && 'border-t')}>
      <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted">
        {asset.thumbUrl ? (
          // A cached 96px downscale, never the original — see assetThumbUrl.
          <img src={asset.thumbUrl} alt="" className="size-full object-cover" loading="lazy" />
        ) : (
          <Icon className="size-4 text-muted-foreground" />
        )}
      </div>

      <div className="min-w-0 flex-1">
        {asset.uses.length === 1 && asset.uses[0].seriesSlug ? (
          <Link
            href={
              asset.uses[0].chapterNumber !== undefined
                ? `/library/editor?slug=${encodeURIComponent(asset.uses[0].seriesSlug)}&chapter=${asset.uses[0].chapterNumber}`
                : `/library/series?slug=${encodeURIComponent(asset.uses[0].seriesSlug)}`
            }
            className="block truncate font-medium text-primary hover:underline"
          >
            {title}
          </Link>
        ) : (
          <p className="truncate font-medium text-primary" data-selectable>
            {title}
          </p>
        )}
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
          <span>{formatBytes(asset.size)}</span>
          <span className="text-faint">·</span>
          <span>{asset.origin === 'import' ? 'Imported' : 'Made by the pipeline'}</span>
          {showName && (
            <>
              <span className="text-faint">·</span>
              <span className="truncate font-mono text-[11px] text-faint">{asset.originalName}</span>
            </>
          )}
          {asset.uses.length === 0 && <Badge variant="warning">Unused</Badge>}
          {asset.uses.length > 1 &&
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
                  <Badge variant="secondary" className="hover:bg-fill-hover">
                    {use.label}
                  </Badge>
                </Link>
              ) : (
                <Badge key={i} variant="secondary">
                  {use.label}
                </Badge>
              ),
            )}
        </div>
      </div>

      {asset.kind === 'audio' &&
        (playing ? (
          <audio src={asset.url} controls autoPlay className="h-8 w-56 shrink-0" />
        ) : (
          // Mounted only when asked for: a page of media elements is most of
          // what made this list heavy.
          <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setPlaying(true)}>
            <Music />
            Play
          </Button>
        ))}

      <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
        <Button
          size="icon"
          variant="ghost"
          className="size-7 text-muted-foreground"
          title="Save a copy"
          aria-label="Save a copy"
          onClick={onSaveAs}
        >
          <Download className="size-3.5" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-7 text-muted-foreground"
          title="Show in folder"
          aria-label="Show in folder"
          onClick={onReveal}
        >
          <FolderOpen className="size-3.5" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-7 text-muted-foreground hover:text-destructive"
          title="Delete"
          aria-label="Delete"
          onClick={onDelete}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

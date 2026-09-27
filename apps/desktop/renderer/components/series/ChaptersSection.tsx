import { useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Download, Film, Loader2, Trash2, Video } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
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
import { Pager } from '@/components/ui/pager'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['list'][number]

const PAGE_SIZE = 25

export function statusVariant(status: string): 'success' | 'secondary' | 'warning' {
  if (status === 'complete') return 'success'
  if (status === 'pending' || status === 'chunked') return 'secondary'
  return 'warning'
}

/**
 * The chapter table. A chapter has two independent axes — does it have its raw
 * image yet ("registered" vs pulled), and how far through the pipeline it is —
 * so both get their own column rather than being collapsed into one badge.
 */
export function ChaptersSection({
  chapters,
  loading,
  seriesSlug,
  onChanged,
}: {
  chapters: Chapter[]
  loading: boolean
  seriesSlug: string
  onChanged: () => void | Promise<void>
}) {
  const [pullingId, setPullingId] = useState<number | null>(null)
  const [page, setPage] = useState(0)

  const pullImage = async (c: Chapter) => {
    if (!c.sourceUrl) {
      toast.error('No source URL available for this chapter')
      return
    }
    setPullingId(c.id)
    try {
      await getTrpc().chapters.scrapeAndRegister.mutate({
        seriesSlug,
        chapterNumber: c.chapterNumber,
        url: c.sourceUrl,
      })
      await onChanged()
      toast.success(`Pulled image for chapter ${c.chapterNumber}`)
    } catch (err) {
      toast.error(`Failed to pull image for chapter ${c.chapterNumber}`, {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setPullingId(null)
    }
  }

  const deleteChapter = async (id: number) => {
    try {
      await getTrpc().chapters.remove.mutate(id)
      await onChanged()
      toast.success('Chapter deleted')
    } catch (err) {
      toast.error('Failed to delete chapter', { description: String(err) })
    }
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading…</p>
  }

  if (chapters.length === 0) {
    return (
      <EmptyState
        icon={Film}
        title="No chapters yet"
        description="Add one from a source URL below, or sync from the linked source to register every chapter at once."
      />
    )
  }

  return (
    <>
    <div className="overflow-hidden rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className="w-24">Chapter</TableHead>
            <TableHead>Summary</TableHead>
            <TableHead className="w-28">Status</TableHead>
            <TableHead className="w-20 text-right">Panels</TableHead>
            <TableHead className="w-20 text-center">Video</TableHead>
            <TableHead className="w-40" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {chapters.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((c) => (
            <TableRow key={c.id}>
              <TableCell className="font-medium">#{c.chapterNumber}</TableCell>

              <TableCell className="max-w-0">
                <p className="truncate text-sm text-muted-foreground" data-selectable>
                  {c.summary || '—'}
                </p>
              </TableCell>

              <TableCell>
                {c.rawImageUrl ? (
                  <Badge variant={statusVariant(c.status)}>{c.status}</Badge>
                ) : (
                  <Badge variant="secondary">no image</Badge>
                )}
              </TableCell>

              <TableCell className="text-right text-sm text-muted-foreground">
                {c.rawImageUrl ? c.panelCount : '—'}
              </TableCell>

              <TableCell className="text-center">
                {c.videoUrl ? (
                  <Video className="mx-auto size-4 text-success" aria-label="Rendered" />
                ) : (
                  <span className="text-muted-foreground" aria-label="Not rendered">
                    —
                  </span>
                )}
              </TableCell>

              <TableCell>
                <div className="flex items-center justify-end gap-1">
                  {c.rawImageUrl ? (
                    <Button variant="outline" size="sm" asChild>
                      <Link
                        href={`/library/chapter?slug=${encodeURIComponent(seriesSlug)}&chapter=${c.chapterNumber}`}
                      >
                        Open <ArrowRight className="ml-1 size-3" />
                      </Link>
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => pullImage(c)}
                      disabled={!c.sourceUrl || pullingId === c.id}
                    >
                      {pullingId === c.id ? (
                        <Loader2 className="mr-1 size-3 animate-spin" />
                      ) : (
                        <Download className="mr-1 size-3" />
                      )}
                      Pull
                    </Button>
                  )}

                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete chapter ${c.chapterNumber}`}
                      >
                        <Trash2 className="size-4 text-destructive" />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete chapter {c.chapterNumber}?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This removes every panel, vision/narration/audio result, and the rendered
                          video for this chapter. This can&apos;t be undone.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={() => deleteChapter(c.id)}>
                          Delete
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
    <Pager page={page} pageSize={PAGE_SIZE} total={chapters.length} onPageChange={setPage} />
    </>
  )
}

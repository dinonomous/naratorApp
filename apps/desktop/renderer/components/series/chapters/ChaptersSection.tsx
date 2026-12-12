import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { ChevronRight, Download, Film, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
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
import { ChapterStateBadge } from '@/components/ChapterStateBadge'
import { getTrpc } from '@/lib/trpc'
import { chapterState, type StageStatuses } from '@/lib/stages'
import { usePending } from '@/hooks/usePending'
import { useFaceModel } from '@/hooks/useFaceModel'
import { Badge } from '@/components/ui/badge'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Chapter = RouterOutputs['chapters']['list'][number]

const PAGE_SIZE = 25

/**
 * The chapter table: where every chapter stands (its status in words),
 * pulling a chapter's image, and the way into one. A pulled
 * row opens on click; the number cell is the real link, for the keyboard.
 */
export function ChaptersSection({
  chapters,
  stages,
  loading,
  seriesSlug,
  onChanged,
}: {
  chapters: Chapter[]
  stages: Record<number, StageStatuses>
  loading: boolean
  seriesSlug: string
  onChanged: () => void | Promise<void>
}) {
  const router = useRouter()
  const pulling = usePending<number>()
  const [page, setPage] = useState(0)
  // Chapters a face-model change left on the old model: their Cast ID needs a re-run.
  const { status: faceModel } = useFaceModel(
    seriesSlug,
    Object.values(stages)
      .map((s) => s.castId)
      .join(),
  )
  const oldFaces = new Map(faceModel?.oldChapters.map((c) => [c.chapterId, c]))

  // Open on the page holding the latest chapter pulled — where work continues —
  // once, when the list first arrives; after that the user drives the pager.
  const placed = useRef(false)
  useEffect(() => {
    if (placed.current || chapters.length === 0) return
    placed.current = true
    let latest = -1
    chapters.forEach((c, i) => {
      if (c.hasRawImage) latest = i
    })
    if (latest > 0) setPage(Math.floor(latest / PAGE_SIZE))
  }, [chapters])

  const chapterHref = (n: number) => `/library/chapter?slug=${encodeURIComponent(seriesSlug)}&chapter=${n}`

  const pullImage = async (c: Chapter) => {
    if (!c.sourceUrl) {
      toast.error('No source URL available for this chapter')
      return
    }
    const url = c.sourceUrl
    try {
      await pulling.track(c.id, () => getTrpc().chapters.scrapeAndRegister.mutate({ seriesSlug, chapterNumber: c.chapterNumber, url }))
      await onChanged()
      toast.success(`Pulled chapter ${c.chapterNumber}`)
    } catch (err) {
      reportError(`Couldn't pull chapter ${c.chapterNumber}`, err)
    }
  }

  // A person's call, so the classifier never overrides it (kind_source 'user').
  const toggleKind = async (c: Chapter) => {
    try {
      await getTrpc().chapters.update.mutate({ id: c.id, kind: c.kind === 'filler' ? 'main' : 'filler' })
      await onChanged()
    } catch (err) {
      reportError(`Couldn't change chapter ${c.chapterNumber}`, err)
    }
  }

  const deleteChapter = async (id: number) => {
    try {
      await getTrpc().chapters.remove.mutate(id)
      await onChanged()
      toast.success('Chapter deleted')
    } catch (err) {
      reportError('Failed to delete chapter', err)
    }
  }

  if (loading) return <LoadingState count={12} />

  if (chapters.length === 0) {
    return (
      <EmptyState
        icon={Film}
        title="No chapters yet"
        description="Sync them from the linked source, or add one below by URL or from image files."
      />
    )
  }

  return (
    <>
      <Pager page={page} pageSize={PAGE_SIZE} total={chapters.length} onPageChange={setPage} className="mb-2 mt-0" />
      <div className="overflow-hidden rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-20">Chapter</TableHead>
              <TableHead>Summary</TableHead>
              <TableHead className="w-40">Status</TableHead>
              <TableHead className="w-28" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {chapters.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((c) => {
              const pulled = Boolean(c.hasRawImage)
              const state = chapterState(stages[c.id] ?? {}, { hasImage: pulled, complete: c.status === 'complete' })
              return (
                <TableRow
                  key={c.id}
                  className={pulled ? 'group cursor-pointer' : 'group'}
                  onClick={pulled ? () => router.push(chapterHref(c.chapterNumber)) : undefined}
                >
                  <TableCell>
                    {pulled ? (
                      <Link
                        href={chapterHref(c.chapterNumber)}
                        className="title-serif rounded-sm text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                      >
                        {c.chapterNumber}
                      </Link>
                    ) : (
                      <span className="font-serif text-[15px] text-muted-foreground">{c.chapterNumber}</span>
                    )}
                  </TableCell>

                  <TableCell className="max-w-0">
                    {c.title && <p className="truncate text-[12px] text-foreground">{c.title}</p>}
                    <p className="truncate text-muted-foreground" data-selectable>
                      {c.summary || '—'}
                    </p>
                  </TableCell>

                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <ChapterStateBadge state={state} />
                      {c.kind === 'filler' && (
                        <Badge
                          variant="secondary"
                          title={`Left out of story memory, ranges and the series job (${c.kindSource === 'user' ? 'set by you' : 'detected'})`}
                        >
                          Side story
                        </Badge>
                      )}
                      {oldFaces.has(c.id) && (
                        <Badge
                          variant="warning"
                          title={`Faces from ${oldFaces.get(c.id)!.modelLabel}: re-run Cast ID to move this chapter over`}
                        >
                          Old face model
                        </Badge>
                      )}
                    </div>
                  </TableCell>

                  <TableCell>
                    {/* Clicks here (and inside the portalled dialog, which bubbles through
                        the React tree) must not open the row. */}
                    <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                      {pulled ? (
                        <ChevronRight className="size-4 text-faint transition-colors group-hover:text-foreground" />
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => pullImage(c)}
                          disabled={!c.sourceUrl || pulling.isPending(c.id)}
                        >
                          {pulling.isPending(c.id) ? <Loader2 className="animate-spin" /> : <Download />}
                          {pulling.isPending(c.id) ? 'Pulling' : 'Pull'}
                        </Button>
                      )}

                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-[12px] text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"
                        onClick={() => toggleKind(c)}
                      >
                        {c.kind === 'filler' ? 'Make main' : 'Side story'}
                      </Button>

                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                            aria-label={`Delete chapter ${c.chapterNumber}`}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Delete chapter {c.chapterNumber}?</AlertDialogTitle>
                            <AlertDialogDescription>
                              This removes every panel, vision, narration and audio result, and the rendered video for this chapter. This
                              can&apos;t be undone.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction onClick={() => deleteChapter(c.id)}>Delete</AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      <Pager page={page} pageSize={PAGE_SIZE} total={chapters.length} onPageChange={setPage} />
    </>
  )
}

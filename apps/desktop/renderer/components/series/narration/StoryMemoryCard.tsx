import { useState } from 'react'
import { Check, Loader2, Pencil, X } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { LoadingState } from '@/components/ui/empty-state'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { cn } from '@/lib/utils'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Memory = RouterOutputs['narration']['memory']['get']

/**
 * What the narrator remembers going into the next chapter (`narration.memory.*`, plan 31): the open threads, each
 * character's note, and one line per chapter. Every row is a chapter's own, so an edit here is a row edit: a
 * re-narration of that chapter writes its own over it, and nothing can be "cleared" by accident.
 */
export function StoryMemoryCard({ slug }: { slug: string }) {
  const { data, loading, refetch } = useQuery<Memory | null>(() => getTrpc().narration.memory.get.query({ seriesSlug: slug }), [slug], null)

  const run = (what: string, save: () => Promise<unknown>) => async () => {
    try {
      await save()
      await refetch()
      toast.success(`${what} saved`)
      return true
    } catch (err) {
      reportError(`Could not save the ${what.toLowerCase()}`, err)
      return false
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Story so far</CardTitle>
        <CardDescription>
          What the narrator remembers going into the next chapter. Each chapter writes its own line, the threads it leaves open, and how it
          changed the characters; a chapter only ever reads what came before it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {loading || !data ? (
          <LoadingState shape="rows" count={4} />
        ) : data.lines.length === 0 ? (
          <p className="text-muted-foreground">Nothing yet: memory is written as each chapter is narrated.</p>
        ) : (
          <>
            <section className="space-y-1.5">
              <h3 className="font-medium">
                Open threads
                {data.threads.chapterNumber !== null && (
                  <span className="ml-2 font-mono text-[11px] text-muted-foreground">after ch{data.threads.chapterNumber}</span>
                )}
              </h3>
              <EditableText
                value={data.threads.items.join('\n')}
                multiline
                empty="No open threads"
                hint="One per line, at most 8"
                onSave={(text) =>
                  run('Threads', () =>
                    getTrpc().narration.memory.setThreads.mutate({
                      seriesSlug: slug,
                      threads: text
                        .split('\n')
                        .map((t) => t.trim())
                        .filter(Boolean),
                    }),
                  )()
                }
              />
            </section>

            <section className="space-y-1.5">
              <h3 className="font-medium">Characters</h3>
              {data.notes.length === 0 ? (
                <p className="text-muted-foreground">No character notes yet.</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {data.notes.map((n) => (
                    <li key={n.castMemberId} className="px-3 py-2">
                      <div className="flex items-baseline gap-2">
                        <span className="font-medium">{n.name}</span>
                        <span className="font-mono text-[11px] text-muted-foreground">ch{n.chapterNumber}</span>
                      </div>
                      <EditableText
                        value={n.note}
                        multiline
                        onSave={(note) =>
                          run('Note', () =>
                            getTrpc().narration.memory.setNote.mutate({ seriesSlug: slug, castMemberId: n.castMemberId, note }),
                          )()
                        }
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="space-y-1.5">
              <h3 className="font-medium">Chapter by chapter</h3>
              <ul className="custom-scrollbar max-h-[28rem] divide-y overflow-y-auto rounded-lg border">
                {data.lines.map((l) => (
                  <li key={l.chapterNumber} className="flex gap-3 px-3 py-2">
                    <span className="w-10 shrink-0 pt-px font-mono text-[11px] text-muted-foreground">ch{l.chapterNumber}</span>
                    <div className="min-w-0 flex-1">
                      <EditableText
                        value={l.line}
                        hint={l.standIn ? 'From the old summary: replaced when this chapter is next narrated' : undefined}
                        onSave={(line) =>
                          run('Line', () =>
                            getTrpc().narration.memory.setLine.mutate({ seriesSlug: slug, chapterNumber: l.chapterNumber, line }),
                          )()
                        }
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** A value shown as text, with a pencil that turns it into a field; Save writes it, Escape or X drops the edit. */
function EditableText({
  value,
  onSave,
  multiline = false,
  empty,
  hint,
}: {
  value: string
  onSave: (value: string) => Promise<boolean>
  multiline?: boolean
  empty?: string
  hint?: string
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  if (draft === null) {
    return (
      <div className="group/edit flex items-start gap-2">
        <p className={cn('min-w-0 flex-1 whitespace-pre-line', !value && 'text-muted-foreground')} title={hint}>
          {value || empty}
        </p>
        <Button
          size="icon"
          variant="ghost"
          className="size-6 shrink-0 opacity-0 transition-opacity group-hover/edit:opacity-100 focus-visible:opacity-100"
          aria-label="Edit"
          onClick={() => setDraft(value)}
        >
          <Pencil className="size-3.5" />
        </Button>
      </div>
    )
  }

  const save = async () => {
    setSaving(true)
    const ok = await onSave(draft)
    setSaving(false)
    if (ok) setDraft(null)
  }

  return (
    <div className="space-y-1.5">
      <textarea
        autoFocus
        value={draft}
        rows={multiline ? 4 : 2}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setDraft(null)
          if (e.key === 'Enter' && !multiline && !e.shiftKey) {
            e.preventDefault()
            void save()
          }
        }}
        className="field-sizing-content w-full resize-none rounded-md border bg-background px-2 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      />
      <div className="flex items-center gap-1.5">
        <Button size="sm" onClick={save} disabled={saving}>
          {saving ? <Loader2 className="animate-spin" /> : <Check />}
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)} disabled={saving}>
          <X />
          Cancel
        </Button>
        {hint && <span className="text-[12px] text-muted-foreground">{hint}</span>}
      </div>
    </div>
  )
}

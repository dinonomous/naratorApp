import { useCallback, useEffect, useState } from 'react'
import { Loader2, UserRoundSearch } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import { cn } from '@/lib/utils'
import { MARK_CLOSE, MARK_OPEN } from '~/features/narration/tags'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Tag = RouterOutputs['chapterTags']['list'][number]
/** What a person picked for one tag: a name, or null for "the story never names them". undefined = untouched. */
type Choice = string | null | undefined

/**
 * Who's who in this chapter (docs/plans/desktop/18-chapter-name-tags.md): the narrator wrote `{#3|…}` where it
 * had no name, and the resolver decided what it could. What it could not decide arrives here as a question:
 * its candidate names, "No name", and a field for any other name. Every other tag is listed under it and can
 * be changed the same way. One Save answers them all, so the summary is rewritten once.
 */
export function NameQuestions({ chapterId, onSaved }: { chapterId: number | undefined; onSaved: () => void | Promise<void> }) {
  const [tags, setTags] = useState<Tag[]>([])
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    if (!chapterId) return
    try {
      setTags(await getTrpc().chapterTags.list.query(chapterId))
    } catch (err) {
      reportError('name tags', err)
    }
  }, [chapterId])
  useEffect(() => {
    load()
  }, [load])

  if (tags.length === 0) return null

  const questions = tags.filter((t) => t.status === 'question' || t.tag === editing)
  const decided = tags.filter((t) => t.status !== 'question' && t.tag !== editing)
  const answers = Object.entries(choices).filter(
    (e): e is [string, string | null] => e[1] !== undefined && (e[1] === null || e[1].trim() !== ''),
  )

  const save = async () => {
    if (!chapterId || answers.length === 0) return
    setSaving(true)
    try {
      const res = await getTrpc().chapterTags.answer.mutate({
        chapterId,
        answers: answers.map(([tag, name]) => ({ tag, name: name?.trim() ?? null })),
      })
      toast.success(res.changed ? `Names saved — ${res.changed} ${res.changed === 1 ? 'line' : 'lines'} updated` : 'Names saved', {
        description: res.questionsLeft ? `${res.questionsLeft} still to answer.` : 'Press Continue to voice the chapter with them.',
      })
      setChoices({})
      setEditing(null)
      await Promise.all([load(), onSaved()])
    } catch (err) {
      reportError('save names', err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mb-8 space-y-3" aria-label="Who's who">
      <div className="flex items-center gap-2">
        <h3 className="section-label">Who's who</h3>
        {answers.length > 0 && (
          <Button size="sm" className="ml-auto" onClick={save} disabled={saving}>
            {saving && <Loader2 className="animate-spin" />}
            Save {answers.length === 1 ? 'answer' : `${answers.length} answers`}
          </Button>
        )}
      </div>

      {questions.map((t) => (
        <QuestionCard key={t.tag} tag={t} choice={choices[t.tag]} onChoose={(c) => setChoices((prev) => ({ ...prev, [t.tag]: c }))} />
      ))}

      {decided.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 text-[12px]">
          {decided.map((t) => (
            <li key={t.tag}>
              <button
                type="button"
                onClick={() => setEditing(t.tag)}
                className="flex items-center gap-1.5 rounded-full bg-fill px-2.5 py-1 hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-ring/60 outline-none"
                title={t.evidence || 'Change this name'}
              >
                <span className="font-mono text-faint">{t.tag}</span>
                <span className={cn(t.status !== 'named' && 'text-muted-foreground italic')}>
                  {t.status === 'named' ? t.name : t.description || 'no name'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** One question: who is this? The lines it appears in, the resolver's candidates, "No name", and a free field. */
function QuestionCard({ tag, choice, onChoose }: { tag: Tag; choice: Choice; onChoose: (c: Choice) => void }) {
  const [typed, setTyped] = useState('')
  const options = [...new Set([...tag.candidates, ...(tag.status === 'named' && tag.name ? [tag.name] : [])])]
  const isCustom = typeof choice === 'string' && !options.includes(choice)

  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex items-start gap-3">
        <UserRoundSearch className="mt-0.5 size-4 shrink-0 text-brand" />
        <div className="min-w-0 space-y-1">
          <p className="text-[14px] font-semibold">
            Who is “{tag.description || tag.tag}”? <span className="font-mono text-[11px] font-normal text-faint">{tag.tag}</span>
          </p>
          {tag.evidence && <p className="text-[12px] text-muted-foreground">{tag.evidence}</p>}
        </div>
      </div>

      {tag.appearances.length > 0 && (
        <div className="flex gap-3 overflow-x-auto pb-1">
          {tag.appearances.slice(0, 4).map((a) => (
            <figure key={a.panelIndex} className="w-56 shrink-0 space-y-1.5">
              {a.imageUrl && (
                <img
                  src={a.imageUrl}
                  alt={`Panel ${a.panelIndex}`}
                  loading="lazy"
                  className="h-28 w-full rounded-md bg-muted object-cover"
                />
              )}
              <figcaption className="line-clamp-3 font-serif text-[13px] leading-snug text-muted-foreground">
                <span className="order-tag mr-1.5">{a.panelIndex}</span>
                <MarkedLine line={a.line} />
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={`Name for ${tag.tag}`}>
        {options.map((name) => (
          <Button
            key={name}
            size="sm"
            variant={choice === name ? 'default' : 'secondary'}
            role="radio"
            aria-checked={choice === name}
            onClick={() => onChoose(name)}
          >
            {name}
          </Button>
        ))}
        <Button
          size="sm"
          variant={choice === null ? 'default' : 'secondary'}
          role="radio"
          aria-checked={choice === null}
          onClick={() => onChoose(null)}
          title={`Keep calling them “${tag.description}”`}
        >
          No name
        </Button>
        <Input
          id={`name-${tag.tag}`}
          value={isCustom ? (choice as string) : typed}
          onChange={(e) => {
            setTyped(e.target.value)
            onChoose(e.target.value)
          }}
          placeholder="Another name…"
          aria-label={`Type a name for ${tag.tag}`}
          className={cn('h-7 w-44 text-[12px]', isCustom && 'ring-2 ring-ring/60')}
          maxLength={80}
        />
      </div>
    </div>
  )
}

/** The line with the tag's own words picked out. */
function MarkedLine({ line }: { line: string }) {
  const parts = line.split(new RegExp(`(${MARK_OPEN}[^${MARK_CLOSE}]*${MARK_CLOSE})`))
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith(MARK_OPEN) ? (
          <mark key={i} className="rounded bg-brand/15 px-0.5 font-semibold text-foreground">
            {part.slice(1, -1)}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  )
}

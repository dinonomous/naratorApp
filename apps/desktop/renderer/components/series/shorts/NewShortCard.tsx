import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Bot, Loader2, Music2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { SHORTS } from '~/features/shorts/shorts.config'
import { chapterSpan } from './ShortCard'

const IMPORT = '__import'

/** The first tile of the Shorts grid: pick a range, a steer and a track, then let the app write it or hand it to a harness. */
export function NewShortCard({
  slug,
  seriesTitle,
  onChanged,
}: {
  slug: string
  seriesTitle: string
  onChanged: () => void | Promise<void>
}) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [direction, setDirection] = useState('')
  const [music, setMusic] = useState('')
  const [busy, setBusy] = useState<'write' | 'hand' | null>(null)
  const [imported, setImported] = useState<{ id: string; name: string; bpm: number | null; drops: number }[]>([])

  const { data: narrated } = useQuery(() => getTrpc().shorts.narratedChapters.query({ slug }), [slug], [])
  const { data: library, refetch: refetchTracks } = useQuery(() => getTrpc().shorts.tracks.query(), [], [])
  const { data: agents } = useQuery(() => getTrpc().mcp.status.query(), [], null)
  const tracks = [...library, ...imported.filter((t) => !library.some((l) => l.id === t.id))]

  // Same shape as the Videos tab's range: the ends are picked, what is inside is shown back, and a gap can't join.
  // Both ends blank is allowed: the writer then picks the chapters itself.
  const lo = Number(from)
  const hi = Number(to)
  const blank = from === '' && to === ''
  const bounded = from !== '' && to !== '' && lo <= hi
  const inRange = useMemo(() => (bounded ? narrated.filter((n) => n >= lo && n <= hi) : []), [bounded, narrated, lo, hi])
  const chapters = blank ? [] : inRange
  const rangeError = blank
    ? null
    : !bounded
      ? from !== '' && to !== ''
        ? 'The first chapter must come before the last.'
        : 'Pick both ends, or leave both blank.'
      : inRange.length === 0
        ? 'No narrated chapter in that range.'
        : inRange.length > SHORTS.writer.maxChapters
          ? `A short draws on at most ${SHORTS.writer.maxChapters} chapters; this range has ${inRange.length}.`
          : null
  const preview =
    rangeError ??
    (blank
      ? narrated.length === 0
        ? 'No chapter has narration yet. Run one through the narration stage first.'
        : 'Leave blank and the writer picks the chapters.'
      : `${chapterSpan(inRange)} · ${inRange.length} narrated chapter${inRange.length === 1 ? '' : 's'}${
          inRange.length < hi - lo + 1 ? ' (chapters without narration are skipped)' : ''
        }.`)
  const ready = rangeError === null && narrated.length > 0

  const importTrack = async () => {
    try {
      const assets = await getTrpc().files.pick.mutate()
      const file = assets.find((a) => a.kind === 'audio')
      if (assets.length > 0 && !file) throw new Error('That is not an audio file.')
      if (!file) return
      setImported((cur) => [...cur, { id: file.id, name: file.originalName ?? file.id, bpm: null, drops: 0 }])
      setMusic(file.id)
      void refetchTracks()
    } catch (err) {
      reportError('Failed to import the track', err)
    }
  }

  const create = () =>
    getTrpc().shorts.create.mutate({
      slug,
      direction: direction.trim() || undefined,
      musicAssetId: music || undefined,
      chapters: chapters.length > 0 ? chapters : undefined,
    })

  const reset = () => {
    setFrom('')
    setTo('')
    setDirection('')
  }

  const write = async () => {
    setBusy('write')
    let id: number | null = null
    try {
      id = (await create()).id
      reset()
      await onChanged()
      await getTrpc().shorts.generate.mutate({ id })
      toast.success('Script written. It is a draft until you render it.')
    } catch (err) {
      reportError('Failed to write the short', err)
    } finally {
      setBusy(null)
      await onChanged()
    }
  }

  const hand = async () => {
    setBusy('hand')
    try {
      const short = await create()
      const prompt = [
        `Write and render a vertical short for "${seriesTitle}" using the narrator MCP server (series slug: ${slug}).`,
        `The short already exists: id ${short.id}${music ? ', with its music track set' : ''}.`,
        chapters.length > 0
          ? `Chapters: ${chapters.join(', ')} (use exactly these).`
          : 'Chapters: choose the ones that carry one mini-arc.',
        direction.trim() ? `Direction: ${direction.trim()}` : '',
        `Start with get_short_brief (series "${slug}"${chapters.length > 0 ? `, chapters [${chapters.join(', ')}]` : ''}), then update_short (id ${short.id}) with the script, then render_short (id ${short.id}).`,
      ]
        .filter(Boolean)
        .join('\n')
      await navigator.clipboard.writeText(prompt)
      reset()
      await onChanged()
      toast.success('Prompt copied', { description: 'Paste it into Claude Code, Codex or OpenCode.' })
    } catch (err) {
      reportError('Failed to hand the short over', err)
    } finally {
      setBusy(null)
    }
  }

  const agentsOff = agents !== null && !agents.running

  return (
    <div className="flex flex-col rounded-xl border border-dashed bg-card p-4">
      <p className="title-serif text-[16px]">New short</p>
      <p className="mt-0.5 text-[12px] text-muted-foreground">A 50–60 s vertical recap with captions and a beat-synced drop.</p>
      <div className="mt-4 flex flex-1 flex-col gap-3">
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5">
            <Label htmlFor="short-from">From chapter</Label>
            <Input
              id="short-from"
              type="number"
              min={1}
              placeholder={narrated.length ? String(narrated[0]) : ''}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="short-to">To chapter</Label>
            <Input
              id="short-to"
              type="number"
              min={1}
              placeholder={narrated.length ? String(narrated[narrated.length - 1]) : ''}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        <p className={`-mt-1 text-[12px] ${rangeError ? 'text-warning' : 'text-muted-foreground'}`}>{preview}</p>
        <div className="space-y-1.5">
          <Label htmlFor="short-direction">What should it be about?</Label>
          <Textarea
            id="short-direction"
            rows={3}
            maxLength={SHORTS.writer.maxDirection}
            placeholder="e.g. the misunderstandings; open on the saint spying"
            value={direction}
            onChange={(e) => setDirection(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="short-music">Music</Label>
          <Select value={music || undefined} onValueChange={(v) => (v === IMPORT ? void importTrack() : setMusic(v))}>
            <SelectTrigger id="short-music" className="w-full">
              <Music2 className="size-3.5 text-muted-foreground" />
              <SelectValue placeholder="Voice only" />
            </SelectTrigger>
            <SelectContent>
              {tracks.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  <span className="truncate">{t.name}</span>
                  <span className="ml-auto pl-3 text-[11px] text-muted-foreground">{trackNote(t)}</span>
                </SelectItem>
              ))}
              {tracks.length > 0 && <SelectSeparator />}
              <SelectItem value={IMPORT}>Import a track…</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="mt-auto flex flex-col gap-2 pt-2">
          <Button onClick={write} disabled={!ready || busy !== null}>
            {busy === 'write' ? <Loader2 className="animate-spin" /> : <Sparkles />}
            {busy === 'write' ? 'Writing…' : 'Write it'}
          </Button>
          <p className="text-center text-[11px] text-muted-foreground">uses your Narrate model, or</p>
          <Button variant="secondary" onClick={hand} disabled={!ready || busy !== null || agentsOff}>
            {busy === 'hand' ? <Loader2 className="animate-spin" /> : <Bot />}
            Hand it to Claude Code, Codex or OpenCode
          </Button>
          {agentsOff && (
            <p className="text-center text-[12px] text-muted-foreground">
              Agents are off.{' '}
              <Link href="/settings" className="font-medium text-primary underline underline-offset-2">
                Turn them on in Settings → Agents
              </Link>
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

function trackNote(t: { bpm: number | null; drops: number }): string {
  return t.bpm === null ? 'not analysed yet' : `${Math.round(t.bpm)} BPM · ${t.drops} drop${t.drops === 1 ? '' : 's'}`
}

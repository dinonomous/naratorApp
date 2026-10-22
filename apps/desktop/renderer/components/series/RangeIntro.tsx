import { useState } from 'react'
import { Loader2, Play, Sparkles, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Segmented } from '@/components/Segmented'
import { getTrpc } from '@/lib/trpc'
import { emotionLook } from '@/lib/emotions'
import { cn } from '@/lib/utils'
import { usePending } from '@/hooks/usePending'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { INTRO } from '~/features/video/intro.config'
import { introSeconds, type IntroAsk, type IntroPart, type IntroStyle } from '~/features/video/introScript'

type ChapterRange = RouterOutputs['chapterRanges']['list'][number]
type Beat = ChapterRange['introBeats'][number]

const STYLES = [
  { id: 'hook', label: 'Hook' },
  { id: 'hook_recap', label: 'Hook + previously' },
] as const satisfies readonly { id: IntroStyle; label: string }[]

const ASKS = [
  { id: 'none', label: 'None' },
  { id: 'subscribe', label: 'Subscribe' },
  { id: 'comment', label: 'Comment' },
] as const satisfies readonly { id: IntroAsk; label: string }[]

const PART_LABEL: Record<IntroPart, string> = { hook: 'Scene', ask: 'Ask', pivot: 'Rewind', recap: 'Previously' }

/** The range's cold open (plan 22): how it is written, its lines for review, and a preview of the render. */
export function RangeIntro({ r, onChanged }: { r: ChapterRange; onChanged: () => void | Promise<void> }) {
  // Drafts: undefined until the user edits, so the saved value shows through until then.
  const [beatsDraft, setBeatsDraft] = useState<Beat[]>()
  const [promptDraft, setPromptDraft] = useState<string>()
  const [showPreview, setShowPreview] = useState(false)
  const generating = usePending<number>()
  const saving = usePending<number>()
  const previewing = usePending<number>()

  const beats = beatsDraft ?? r.introBeats
  const dirty = beatsDraft !== undefined
  const prompt = promptDraft ?? r.introPrompt
  const seconds = introSeconds(beats)
  const busy = generating.isPending(r.id) || saving.isPending(r.id) || previewing.isPending(r.id)

  const update = async (values: Omit<Parameters<ReturnType<typeof getTrpc>['chapterRanges']['update']['mutate']>[0], 'id'>) => {
    await getTrpc().chapterRanges.update.mutate({ id: r.id, ...values })
    await onChanged()
  }

  const setOption = async (values: { introStyle?: IntroStyle; introAsk?: IntroAsk; introEnabled?: boolean }) => {
    try {
      await update(values)
    } catch (err) {
      toast.error('Failed to save the intro setting', { description: String(err) })
    }
  }

  const generate = async () => {
    const askedRecap = r.introStyle === 'hook_recap'
    try {
      const updated = await generating.track(r.id, () => getTrpc().chapterRanges.generateIntro.mutate({ id: r.id, direction: prompt }))
      setBeatsDraft(undefined)
      setPromptDraft(updated.introPrompt)
      setShowPreview(false)
      await onChanged()
      if (askedRecap && updated.introStyle === 'hook') {
        toast.success('Intro written as a hook only', {
          description: 'No chapter before this range has a story summary to recap.',
        })
      } else {
        toast.success('Intro written — review the lines before rendering')
      }
    } catch (err) {
      toast.error('Failed to write the intro', { description: String(err) })
    }
  }

  const save = async () => {
    try {
      await saving.track(r.id, () =>
        update({ introBeats: beats.map(({ part, panelId, text, emotion, intensity }) => ({ part, panelId, text, emotion, intensity })) }),
      )
      setBeatsDraft(undefined)
      toast.success('Intro saved')
    } catch (err) {
      toast.error('Failed to save the intro', { description: String(err) })
    }
  }

  const preview = async () => {
    try {
      await previewing.track(r.id, () => getTrpc().chapterRanges.previewIntro.mutate(r.id))
      await onChanged()
      setShowPreview(true)
    } catch (err) {
      toast.error('Failed to render the intro', { description: String(err) })
    }
  }

  const editBeat = (i: number, text: string) => setBeatsDraft(beats.map((b, j) => (j === i ? { ...b, text } : b)))
  const removeBeat = (i: number) => setBeatsDraft(beats.filter((_, j) => j !== i))

  return (
    <div className="space-y-2.5 border-t pt-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented
          label="Intro style"
          value={r.introStyle}
          options={STYLES}
          onChange={(introStyle) => void setOption({ introStyle })}
          disabled={busy}
        />
        <Segmented label="Ask" value={r.introAsk} options={ASKS} onChange={(introAsk) => void setOption({ introAsk })} disabled={busy} />
      </div>
      {r.introAsk === 'subscribe' && (
        <p className="text-[12px] text-muted-foreground">
          Asking before the story delivers usually costs viewers, so the ask comes after the hook.
        </p>
      )}

      <Label htmlFor={`intro-prompt-${r.id}`}>Your direction (optional)</Label>
      {/* maxLength from intro.config, which is import-free; the server caps it too. */}
      <Textarea
        id={`intro-prompt-${r.id}`}
        value={prompt}
        onChange={(e) => setPromptDraft(e.target.value)}
        placeholder="e.g. open on the betrayal in chapter 40, keep her identity a mystery"
        maxLength={INTRO.maxDirection}
        rows={2}
        disabled={busy}
      />
      <Button size="sm" variant="secondary" onClick={generate} disabled={busy}>
        {generating.isPending(r.id) ? <Loader2 className="animate-spin" /> : <Sparkles />}
        {r.introBeats.length > 0 ? 'Write another' : 'Write one'}
      </Button>

      {beats.length > 0 && (
        <>
          <ol className="space-y-2">
            {beats.map((beat, i) => {
              const { color, icon: Icon } = emotionLook(beat.emotion)
              const words = beat.text.trim().split(/\s+/).filter(Boolean).length
              const over = words > INTRO.maxWords[beat.part]
              return (
                <li key={`${beat.panelId}-${i}`} className="flex gap-2">
                  <img src={beat.panelUrl} alt="" className="h-16 w-12 shrink-0 rounded-md bg-fill object-cover" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground">{PART_LABEL[beat.part]}</span>
                      {beat.chapterNumber !== null && <span>· ch {beat.chapterNumber}</span>}
                      <Icon className="size-3" style={{ color }} aria-label={beat.emotion} />
                      <span className={cn('ml-auto tabular-nums', over && 'text-destructive')}>
                        {words}/{INTRO.maxWords[beat.part]}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-5 text-muted-foreground hover:text-destructive"
                        onClick={() => removeBeat(i)}
                        aria-label="Remove this line"
                        disabled={busy}
                      >
                        <X className="size-3" />
                      </Button>
                    </div>
                    <textarea
                      value={beat.text}
                      onChange={(e) => editBeat(i, e.target.value)}
                      rows={1}
                      className="caption-box field-sizing-content resize-none"
                      disabled={busy}
                    />
                  </div>
                </li>
              )
            })}
          </ol>

          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('text-[12px] tabular-nums text-muted-foreground', seconds > INTRO.maxSeconds && 'text-destructive')}>
              ≈ {Math.round(seconds)} s · {beats.length} line{beats.length === 1 ? '' : 's'}
            </span>
            <label className="ml-auto flex items-center gap-1.5 text-[12px]">
              <Checkbox checked={r.introEnabled} onCheckedChange={(v) => void setOption({ introEnabled: v === true })} disabled={busy} />
              Include in render
            </label>
          </div>
          <div className="flex gap-1.5">
            <Button size="sm" variant="secondary" onClick={preview} disabled={busy || dirty}>
              {previewing.isPending(r.id) ? <Loader2 className="animate-spin" /> : <Play />}
              {previewing.isPending(r.id) ? 'Rendering' : 'Preview'}
            </Button>
            {dirty && (
              <>
                <Button size="sm" onClick={save} disabled={busy}>
                  {saving.isPending(r.id) && <Loader2 className="animate-spin" />}
                  Save
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setBeatsDraft(undefined)} disabled={busy}>
                  Discard
                </Button>
              </>
            )}
          </div>
          {showPreview && r.introUrl && !dirty && (
            <video src={r.introUrl} controls autoPlay className="aspect-video w-full rounded-lg bg-black" />
          )}
        </>
      )}
    </div>
  )
}

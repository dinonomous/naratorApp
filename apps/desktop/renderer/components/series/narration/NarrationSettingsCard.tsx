import { useEffect, useState } from 'react'
import { Loader2, Play } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Series = RouterOutputs['series']['get']

const NARRATOR_MODES = [
  { value: 'ghost', label: 'Ghost', hint: 'Cold, sparse — action / military' },
  { value: 'herald', label: 'Herald', hint: 'Power-fantasy build-and-land' },
  { value: 'witness', label: 'Witness', hint: 'Flowing storyteller — romance / drama' },
  { value: 'descent', label: 'Descent', hint: 'Clinical horror / thriller' },
  { value: 'riot', label: 'Riot', hint: 'Deadpan comedy — gag manhwa / reaction faces' },
  { value: 'custom', label: 'Write your own', hint: 'Your channel’s voice, in your words' },
]

// main/features/narration/prompts/personality/index.ts CUSTOM_STYLE_MAX
const STYLE_MAX = 6000

const NARRATION_PERSONS = [
  { value: 'third', label: 'Third person', hint: 'Outside the characters' },
  { value: 'interior_peaks', label: 'Third person, interior peaks', hint: 'Dips inside at high beats' },
  { value: 'first', label: 'First person', hint: 'Inside the viewpoint character' },
]

// What an unset series actually runs with — main/features/narration/prompts/personality/index.ts
// (DEFAULT_MODE, MODE_DEFAULT_PERSON). Shown here so the form never claims a voice the backend isn't using.
const savedMode = (s: Series) => s.narratorMode || 'witness'
const savedPerson = (s: Series) => s.narrationPerson || (savedMode(s) === 'witness' ? 'interior_peaks' : 'third')

/** Everything that shapes how this series is narrated. Saved to the `series` row. */
export function NarrationSettingsCard({ slug, series, onSaved }: { slug: string; series: Series; onSaved: () => void | Promise<void> }) {
  const [genre, setGenre] = useState(series.genre || '')
  const [defaultTone, setDefaultTone] = useState(series.defaultTone || '')
  const [userHints, setUserHints] = useState(series.userHints || '')
  const [narratorMode, setNarratorMode] = useState(savedMode(series))
  const [narrationPerson, setNarrationPerson] = useState(savedPerson(series))
  const [narratorStyle, setNarratorStyle] = useState(series.narratorStyle || '')
  const [houseStyle, setHouseStyle] = useState(series.narratorHouseStyle)
  const [saving, setSaving] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [preview, setPreview] = useState<{ chapterNumber: number; panels: number; text: string } | null>(null)

  // Seed once the series actually arrives; the initialisers above run on the
  // first render, which for a fresh navigation is before the query resolves.
  useEffect(() => {
    setGenre(series.genre || '')
    setDefaultTone(series.defaultTone || '')
    setUserHints(series.userHints || '')
    setNarratorMode(savedMode(series))
    setNarrationPerson(savedPerson(series))
    setNarratorStyle(series.narratorStyle || '')
    setHouseStyle(series.narratorHouseStyle)
  }, [series])

  const dirty =
    genre !== (series.genre || '') ||
    defaultTone !== (series.defaultTone || '') ||
    userHints !== (series.userHints || '') ||
    narratorMode !== savedMode(series) ||
    narrationPerson !== savedPerson(series) ||
    narratorStyle !== (series.narratorStyle || '') ||
    houseStyle !== series.narratorHouseStyle

  const custom = narratorMode === 'custom'

  const startFrom = async (mode: string) => {
    try {
      setNarratorStyle(await getTrpc().narration.builtinVoice.query({ mode }))
    } catch (err) {
      reportError('Failed to load that style', err)
    }
  }

  const runPreview = async () => {
    setPreviewing(true)
    try {
      setPreview(
        await getTrpc().narration.previewStyle.mutate({ seriesSlug: slug, narratorMode, narratorStyle, narratorHouseStyle: houseStyle }),
      )
    } catch (err) {
      reportError('Preview failed', err)
    } finally {
      setPreviewing(false)
    }
  }

  const save = async () => {
    setSaving(true)
    try {
      await getTrpc().series.update.mutate({
        slug,
        genre,
        defaultTone,
        userHints,
        narratorMode,
        narrationPerson,
        narratorStyle,
        narratorHouseStyle: houseStyle,
      })
      await onSaved()
      toast.success('Series settings saved')
    } catch (err) {
      reportError('Failed to save settings', err)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Narrator</CardTitle>
        <CardDescription>
          Steers every vision and narration call for this series. Changes apply from the next run; narration already written is untouched.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="s-mode">Narrator mode</Label>
          <Select value={narratorMode} onValueChange={setNarratorMode}>
            <SelectTrigger id="s-mode" className="w-full py-1.5 data-[size=default]:h-auto">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NARRATOR_MODES.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  <span className="flex flex-col items-start">
                    <span>{m.label}</span>
                    <span className="text-[11px] text-muted-foreground">{m.hint}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="s-person">Narration person</Label>
          <Select value={narrationPerson} onValueChange={setNarrationPerson}>
            <SelectTrigger id="s-person" className="w-full py-1.5 data-[size=default]:h-auto">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NARRATION_PERSONS.map((p) => (
                <SelectItem key={p.value} value={p.value}>
                  <span className="flex flex-col items-start">
                    <span>{p.label}</span>
                    <span className="text-[11px] text-muted-foreground">{p.hint}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {custom && (
          <div className="space-y-2 sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="s-style">Your narrator style</Label>
              <Select value="" onValueChange={startFrom}>
                <SelectTrigger size="sm" className="w-auto">
                  <SelectValue placeholder="Start from…" />
                </SelectTrigger>
                <SelectContent>
                  {NARRATOR_MODES.filter((m) => m.value !== 'custom').map((m) => (
                    <SelectItem key={m.value} value={m.value}>
                      {m.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Textarea
              id="s-style"
              value={narratorStyle}
              onChange={(e) => setNarratorStyle(e.target.value.slice(0, STYLE_MAX))}
              rows={10}
              className="max-h-[28rem] overflow-y-auto"
              placeholder="Who the narrator is, how they sound, what they notice, what they never say."
            />
            <div className="flex items-center justify-between gap-3 text-[12px] text-muted-foreground">
              <label className="flex items-center gap-2">
                <Checkbox checked={houseStyle} onCheckedChange={(v) => setHouseStyle(v === true)} />
                Keep the house style under it (smooth telling, reported speech, names)
              </label>
              <span className="font-mono tabular-nums">
                {narratorStyle.length}/{STYLE_MAX}
              </span>
            </div>
            <p className="text-[12px] text-muted-foreground">
              The app&apos;s own rules (what the narrator is given, how people are named, plain text for the voice) always apply on top. An
              empty style narrates as Witness.
            </p>
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={runPreview} disabled={previewing || !narratorStyle.trim()}>
                {previewing ? <Loader2 className="animate-spin" /> : <Play />}
                Preview on one batch
              </Button>
              <span className="text-[12px] text-muted-foreground">One call on your narrate model. Nothing is saved.</span>
            </div>
            {preview && (
              <div className="space-y-1">
                <p className="text-[12px] text-muted-foreground">
                  Chapter {preview.chapterNumber}, first {preview.panels} panels
                </p>
                <div className="caption-box whitespace-pre-wrap">{preview.text}</div>
              </div>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="s-genre">Genre</Label>
          <Input id="s-genre" value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="action, comedy, romance…" />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="s-tone">Default tone</Label>
          <Input id="s-tone" value={defaultTone} onChange={(e) => setDefaultTone(e.target.value)} placeholder="tense military prologue" />
        </div>

        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="s-hints">Creator hints</Label>
          <Textarea
            id="s-hints"
            value={userHints}
            onChange={(e) => setUserHints(e.target.value)}
            rows={3}
            placeholder="Spoiler-safe context for the narrator"
          />
          <p className="text-[12px] text-muted-foreground">
            Anything the narrator should know but the panels don&apos;t show. Keep it spoiler-safe — it is in scope for every chapter,
            including ones before the reveal.
          </p>
        </div>

        <div className="sm:col-span-2">
          <Button onClick={save} disabled={saving || !dirty}>
            {saving && <Loader2 className="animate-spin" />}
            {dirty ? 'Save settings' : 'Saved'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

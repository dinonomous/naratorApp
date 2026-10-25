import { useEffect, useState } from 'react'
import { AudioLines, BookOpen, Check, Globe, Loader2, Pencil, Undo2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { LoadingState } from '@/components/ui/empty-state'
import { Segmented } from '@/components/ui/segmented'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { reportError } from '@/lib/report'
import { describeVoice, profileProblem, type VoiceProfile } from '~/features/tts/voiceProfile'
import { ENGINE_META } from '~/features/tts/engines/meta'
import { DEFAULT_LANGUAGE, getLanguage } from '~/shared/language'
import { VoiceProfileEditor } from './VoiceProfileEditor'

const SOURCES = [
  { id: 'default', label: 'App default', icon: Globe },
  { id: 'custom', label: 'Own voice', icon: BookOpen },
] as const

/** What a profile sounds like: the voice's name, then accent or model, engine and speed. */
function voiceSummary(p: VoiceProfile): { name: string; detail: string } {
  const engine = ENGINE_META[p.engine].name
  const speed = `${p.speed.toFixed(2)}×`
  if (p.engine === 'kokoro') {
    const { name, kind } = describeVoice(p.kokoro.baseVoice)
    return { name, detail: `${kind} · ${engine} · ${speed}` }
  }
  return { name: p.openrouter.voice || 'No voice chosen', detail: `${p.openrouter.model || 'no model'} · ${engine} · ${speed}` }
}

/**
 * Loads, edits and saves a voice profile. Without `seriesSlug` it is the app default (Settings); with one it is
 * that series' voice, which either follows the app default or is the series' own. A series is one narrator, so
 * there is no chapter level. `collapsible` shows only the summary until "Edit voice".
 */
export function VoiceCard({ seriesSlug, onSaved, collapsible }: { seriesSlug?: string; onSaved?: () => void; collapsible?: boolean }) {
  const { data, loading, refetch } = useQuery<RouterOutputs['tts']['profile'] | null>(
    () => getTrpc().tts.profile.query({ seriesSlug }),
    [seriesSlug],
    null,
  )
  const [draft, setDraft] = useState<VoiceProfile | null>(null)
  const [custom, setCustom] = useState(false)
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState(!collapsible)

  useEffect(() => {
    if (!data) return
    setCustom(Boolean(seriesSlug && data.series))
    setDraft(seriesSlug ? (data.series ?? data.app) : data.app)
  }, [data, seriesSlug])

  if (loading || !data || !draft) return <LoadingState shape="cards" count={1} />

  const saved = (seriesSlug ? data.series : null) ?? data.app
  const followsDefault = Boolean(seriesSlug) && !custom
  const editing = open && !followsDefault
  const dirty = !followsDefault && JSON.stringify(draft) !== JSON.stringify(saved)
  // The rule the API and the TTS stage enforce: the editor shows it at the field, and Save waits for it.
  const problem = followsDefault ? null : profileProblem(draft, getLanguage(DEFAULT_LANGUAGE))
  const { name, detail } = voiceSummary(followsDefault ? data.app : draft)

  const run = async (what: string, action: () => Promise<unknown>) => {
    setSaving(true)
    try {
      await action()
      await refetch()
      onSaved?.()
      toast.success(what)
    } catch (err) {
      reportError(what, err)
    } finally {
      setSaving(false)
    }
  }

  const save = () =>
    run(seriesSlug ? 'Saved the series voice' : 'Saved the default voice', () =>
      seriesSlug ? getTrpc().tts.setSeriesProfile.mutate({ seriesSlug, profile: draft }) : getTrpc().tts.setAppProfile.mutate(draft),
    )

  const setSource = (source: (typeof SOURCES)[number]['id']) => {
    if (source === 'custom') {
      setCustom(true)
      setDraft(saved)
    } else if (data.series) {
      // Back to the default: the series' own profile is dropped.
      void run('This series now uses the default voice', () =>
        getTrpc().tts.setSeriesProfile.mutate({ seriesSlug: seriesSlug!, profile: null }),
      )
    } else setCustom(false)
  }

  return (
    <Card>
      <CardContent className="space-y-5">
        <div className="flex items-center gap-3">
          <span className="tile-tts grid size-9 shrink-0 place-items-center rounded-lg" aria-hidden="true">
            <AudioLines className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium text-primary">{name}</p>
            <p className="truncate text-[12px] text-muted-foreground">
              {detail}
              {seriesSlug && !editing && (followsDefault ? ' · app default' : ' · this series only')}
            </p>
          </div>
          {collapsible && (
            <Button size="sm" variant="secondary" onClick={() => setOpen(!open)}>
              {open ? <Check /> : <Pencil />}
              {open ? 'Done' : 'Edit voice'}
            </Button>
          )}
        </div>

        {open && seriesSlug && (
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              label="Voice for this series"
              value={custom ? 'custom' : 'default'}
              options={SOURCES}
              onChange={setSource}
              disabled={saving}
            />
            <p className="text-[12px] text-muted-foreground">
              {followsDefault ? 'Set in Settings → Narrator voice.' : 'Used by every chapter of this series.'}
            </p>
          </div>
        )}

        {editing && <VoiceProfileEditor value={draft} onChange={setDraft} disabled={saving} />}

        {editing && dirty && (
          <div className="flex items-center gap-2 border-t pt-4 animate-in fade-in">
            <span className="mr-auto text-[12px] text-muted-foreground">Unsaved changes</span>
            <Button variant="ghost" onClick={() => setDraft(saved)} disabled={saving}>
              <Undo2 />
              Discard
            </Button>
            <Button onClick={save} disabled={saving || Boolean(problem)} title={problem ?? undefined}>
              {saving ? <Loader2 className="animate-spin" /> : <Check />}
              Save
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

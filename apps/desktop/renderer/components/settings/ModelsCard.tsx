import { useState } from 'react'
import { Loader2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from '@/hooks/useQuery'
// slots.ts, not the settings index: the index imports electron.
import {
  MODEL_SLOTS,
  PROVIDER_LABELS,
  SLOT_IDS,
  THINKING_LEVELS,
  unmetNeeds,
  type ModelChoice,
  type ModelInfo,
  type ModelSlot,
  type Provider,
  type Thinking,
} from '~/shared/settings/slots'
import type { VisionImageLayout } from '~/shared/media/sheetLayout'

type Settings = RouterOutputs['settings']['get']

function ModelRow({
  slot,
  saved,
  keySet,
  onChange,
}: {
  slot: ModelSlot
  saved: ModelChoice | null
  keySet: Record<Provider, boolean>
  onChange: () => void
}) {
  const def = MODEL_SLOTS[slot]
  const [draft, setDraft] = useState<ModelChoice>(
    saved ?? { provider: def.providers[0], model: '', thinking: def.defaultThinking ?? 'off' },
  )
  const [busy, setBusy] = useState(false)

  // Gemini only lists its models for a valid key; the other providers list
  // publicly. Keyed on the key's presence too, so saving one re-reads the list.
  const needsKeyToList = draft.provider === 'gemini' && !keySet.gemini
  const catalog = useQuery<ModelInfo[]>(
    needsKeyToList ? null : () => getTrpc().settings.models.query({ provider: draft.provider }),
    [draft.provider, keySet.gemini],
    [],
  )

  // useQuery keeps the previous provider's list until the new one lands; judging
  // a model against the wrong catalog would warn about the wrong thing.
  const models = needsKeyToList || catalog.loading ? [] : catalog.data
  const listId = `models-${slot}`
  const info = models.find((m) => m.id === draft.model.trim())
  const problems = info ? unmetNeeds(slot, info) : []
  const unlisted = Boolean(draft.model.trim()) && !info && models.length > 0
  const dirty = !saved || saved.provider !== draft.provider || saved.model !== draft.model.trim() || saved.thinking !== draft.thinking

  const save = async () => {
    setBusy(true)
    try {
      await getTrpc().settings.setModel.mutate({ slot, ...draft, model: draft.model.trim() })
      toast.success(`${def.label}: ${draft.model.trim()}`)
      onChange()
    } catch (err) {
      reportError(def.label, err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2 py-4">
      <div className="flex items-baseline gap-2">
        <span className="font-medium text-primary">{def.label}</span>
        {!saved && <Badge variant="warning">not set</Badge>}
        <span className="text-[12px] text-muted-foreground">{def.purpose}</span>
      </div>

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && draft.model.trim()) save()
        }}
      >
        <Select
          value={draft.provider}
          // A model id means nothing on another provider, so switching clears it.
          onValueChange={(provider) => setDraft({ ...draft, provider: provider as ModelChoice['provider'], model: '' })}
        >
          <SelectTrigger className="h-8 w-36 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {def.providers.map((p) => (
              <SelectItem key={p} value={p}>
                {PROVIDER_LABELS[p]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* A native datalist: searchable, and still takes an id that isn't listed. */}
        <Input
          list={listId}
          spellCheck={false}
          placeholder={catalog.loading && !needsKeyToList ? 'Loading models…' : `e.g. ${def.example}`}
          value={draft.model}
          onChange={(e) => setDraft({ ...draft, model: e.target.value })}
          className="h-8 min-w-0 flex-1 font-mono text-xs"
        />
        <datalist id={listId}>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </datalist>

        {def.defaultThinking !== null && (
          <Select value={draft.thinking} onValueChange={(t) => setDraft({ ...draft, thinking: t as Thinking })}>
            <SelectTrigger className="h-8 w-32 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {THINKING_LEVELS.map((t) => (
                <SelectItem key={t} value={t}>
                  {t === 'off' ? 'thinking off' : `thinking ${t}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Button type="submit" size="sm" disabled={busy || !dirty || !draft.model.trim()}>
          {busy && <Loader2 className="size-4 animate-spin" />} Save
        </Button>
      </form>

      {needsKeyToList && <p className="text-xs text-muted-foreground">Add a Gemini key above to list its models.</p>}
      {!needsKeyToList && !catalog.loading && catalog.error !== null && (
        <p className="text-xs text-destructive">
          Couldn&apos;t load {PROVIDER_LABELS[draft.provider]} models:{' '}
          {catalog.error instanceof Error ? catalog.error.message : String(catalog.error)}
        </p>
      )}
      {problems.length > 0 && (
        <p className="flex items-center gap-1 text-xs text-warning">
          <TriangleAlert className="size-3" /> This model {problems.join(', ')} — {def.label} needs it.
        </p>
      )}
      {unlisted && (
        <p className="text-xs text-muted-foreground">Not in {PROVIDER_LABELS[draft.provider]}&apos;s list — it will be sent as typed.</p>
      )}
    </div>
  )
}

/** Plan 37 V1(c): how vision sends a batch's panels. Saves on change; read when the next vision stage starts. */
function VisionLayoutRow({ saved, onChange }: { saved: VisionImageLayout; onChange: () => void }) {
  const save = async (layout: VisionImageLayout) => {
    try {
      await getTrpc().settings.setVisionImageLayout.mutate({ layout })
      toast.success(`Vision images: ${layout === 'sheet' ? 'one sheet per batch' : 'one image per panel'}`)
      onChange()
    } catch (err) {
      reportError('Vision images', err)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
      <span className="font-medium text-primary">Vision images</span>
      <Select value={saved} onValueChange={(v) => save(v as VisionImageLayout)}>
        <SelectTrigger className="h-8 w-36 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="panel">One per panel</SelectItem>
          <SelectItem value="sheet">Sheet per batch</SelectItem>
        </SelectContent>
      </Select>
      <span className="text-[12px] text-muted-foreground">
        Sheets put a batch&apos;s panels in one image: about a fifth of the image tokens, smaller text.
      </span>
    </div>
  )
}

/** One row per pipeline role. A stage whose row is unset fails at its start, naming this page. */
export function ModelsCard({ settings, onChange }: { settings: Settings; onChange: () => void }) {
  const keySet = Object.fromEntries(Object.entries(settings.keys).map(([p, status]) => [p, status.set && !status.unreadable])) as Record<
    Provider,
    boolean
  >
  return (
    <Card>
      <CardContent className="divide-y">
        {SLOT_IDS.map((slot) => (
          <div key={slot} className="divide-y">
            <ModelRow slot={slot} saved={settings.models[slot]} keySet={keySet} onChange={onChange} />
            {slot === 'vision' && <VisionLayoutRow saved={settings.visionImageLayout} onChange={onChange} />}
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

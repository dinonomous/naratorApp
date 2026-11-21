import { AudioWaveform, Boxes, Drama, Fingerprint, Mic, Waves } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { UNIT_RANGE } from '~/features/tts/engines/elevenlabs/spec'
import { Field, Range } from '../fields'
import type { EngineSectionProps, EngineUi } from './types'

type Catalog = RouterOutputs['tts']['elevenlabsCatalog']

const fraction = (v: number) => v.toFixed(2)

export const elevenlabsUi: EngineUi<'elevenlabs'> = {
  icon: AudioWaveform,
  leanLabel: 'Expression',
  Voice: ElevenLabsVoice,
  tuning: {
    label: 'delivery',
    Rows: ({ value, onChange }) => (
      <>
        <Field icon={Waves} label="Stability" hint="Lower is livelier. Emotional lines go lower still, by each emotion's expression.">
          <Range
            label="Stability"
            value={value.stability}
            range={UNIT_RANGE}
            step={0.05}
            format={fraction}
            onChange={(stability) => onChange({ stability })}
          />
        </Field>
        <Field icon={Fingerprint} label="Similarity" hint="How closely it keeps to the original voice.">
          <Range
            label="Similarity"
            value={value.similarity}
            range={UNIT_RANGE}
            step={0.05}
            format={fraction}
            onChange={(similarity) => onChange({ similarity })}
          />
        </Field>
        <Field icon={Drama} label="Style" hint="Exaggerates the speaker's delivery. Above 0, each line takes longer to voice.">
          <Range
            label="Style"
            value={value.style}
            range={UNIT_RANGE}
            step={0.05}
            format={fraction}
            onChange={(style) => onChange({ style })}
          />
        </Field>
      </>
    ),
  },
}

/** Model and voice from the account: its text-to-speech models and its voice library. */
function ElevenLabsVoice({ value, onChange, listen, problem }: EngineSectionProps<'elevenlabs'>) {
  const { data, loading, error } = useQuery<Catalog | null>(() => getTrpc().tts.elevenlabsCatalog.query({}), [], null)
  if (error)
    return (
      <Field icon={Boxes} label="Model">
        <p className="pt-1.5 text-[12px] text-destructive">
          {/* The server's words name the fix (no key, a rejected key); the fallback covers anything without one. */}
          {error instanceof Error && error.message
            ? error.message
            : 'Couldn’t load your ElevenLabs voices. Check the ElevenLabs key under Providers.'}
        </p>
      </Field>
    )
  const models = data?.models ?? []
  const voices = data?.voices ?? []
  return (
    <>
      <Field icon={Boxes} label="Model">
        <Select value={value.model || undefined} onValueChange={(model) => onChange({ model })} disabled={loading}>
          <SelectTrigger className="w-full" aria-label="Model">
            <SelectValue placeholder={loading ? 'Loading models…' : 'Choose a model'} />
          </SelectTrigger>
          <SelectContent>
            {models.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field icon={Mic} label="Voice" error={problem}>
        <div className="flex gap-2">
          <Select
            value={value.voiceId || undefined}
            onValueChange={(voiceId) => onChange({ voiceId, voiceName: voices.find((v) => v.id === voiceId)?.name ?? '' })}
            disabled={loading}
          >
            <SelectTrigger className="w-full" aria-label="Voice">
              <SelectValue placeholder={loading ? 'Loading voices…' : 'Choose a voice'}>
                {value.voiceId ? value.voiceName || value.voiceId : undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {voices.map((v) => (
                <SelectItem key={v.id} value={v.id}>
                  {v.name}
                  {v.detail && <span className="text-muted-foreground"> · {v.detail}</span>}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {listen}
        </div>
      </Field>
    </>
  )
}

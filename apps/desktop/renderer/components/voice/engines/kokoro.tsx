import { Blend, Cpu, Mic, Spline } from 'lucide-react'
import { Segmented } from '@/components/ui/segmented'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { BLEND_POWER_RANGE, KOKORO_VOICES, describeVoice } from '~/features/tts/engines/kokoro/spec'
import { Field, Range } from '../fields'
import type { EngineUi } from './types'

const MIX_OPTIONS = [
  { id: 'on', label: 'On' },
  { id: 'off', label: 'Off' },
] as const

/** Kokoro's voices under "American female", "American male", … in list order. */
const VOICE_GROUPS = Object.entries(
  KOKORO_VOICES.reduce<Record<string, string[]>>((groups, id) => {
    ;(groups[describeVoice(id).kind] ??= []).push(id)
    return groups
  }, {}),
)

export const kokoroUi: EngineUi<'kokoro'> = {
  icon: Cpu,
  leanLabel: 'Voice lean',
  Voice: ({ value, onChange, listen }) => (
    <Field icon={Mic} label="Voice">
      <div className="flex gap-2">
        <VoiceSelect label="Voice" value={value.baseVoice} onChange={(baseVoice) => onChange({ baseVoice })} />
        {listen}
      </div>
    </Field>
  ),
  tuning: {
    label: 'voice mix',
    Rows: ({ value, onChange }) => (
      <>
        <Field
          icon={Blend}
          label="Voice mix"
          hint={value.mix ? undefined : 'Every line in the main voice; emotion shapes only pace and pauses.'}
        >
          <Segmented
            label="Voice mix"
            value={value.mix ? 'on' : 'off'}
            options={MIX_OPTIONS}
            onChange={(id) => onChange({ mix: id === 'on' })}
          />
        </Field>
        {value.mix && (
          <>
            <Field icon={Mic} label="Emotion voice" hint="Charged lines lean toward this voice.">
              <VoiceSelect label="Emotion voice" value={value.emotionVoice} onChange={(emotionVoice) => onChange({ emotionVoice })} />
            </Field>
            <Field icon={Spline} label="Mix curve" hint="Lower reaches the emotion voice sooner.">
              <Range
                label="Mix curve"
                value={value.blendPower}
                range={BLEND_POWER_RANGE}
                step={0.1}
                format={(v) => v.toFixed(1)}
                onChange={(blendPower) => onChange({ blendPower })}
              />
            </Field>
          </>
        )}
      </>
    ),
  },
}

function VoiceSelect({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const { name, kind } = describeVoice(value)
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-full" aria-label={label}>
        <SelectValue>
          {name} <span className="text-muted-foreground">· {kind}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {VOICE_GROUPS.map(([kind, ids]) => (
          <SelectGroup key={kind}>
            <SelectLabel>{kind}</SelectLabel>
            {ids.map((id) => (
              <SelectItem key={id} value={id}>
                {describeVoice(id).name}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  )
}

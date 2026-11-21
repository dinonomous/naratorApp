import { Boxes, Cloud, Mic } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { Field } from '../fields'
import type { EngineSectionProps, EngineUi } from './types'

type SpeechModels = RouterOutputs['tts']['speechModels']

export const openrouterUi: EngineUi<'openrouter'> = { icon: Cloud, Voice: OpenRouterVoice }

/** Model and voice from OpenRouter's speech catalog: only models with named voices, and a voice is required. */
function OpenRouterVoice({ value, onChange, listen, problem }: EngineSectionProps<'openrouter'>) {
  const { data: models, loading, error } = useQuery<SpeechModels>(() => getTrpc().tts.speechModels.query({}), [], [])
  const voices = models.find((m) => m.id === value.model)?.voices ?? []
  if (error)
    return (
      <Field icon={Boxes} label="Model">
        <p className="pt-1.5 text-[12px] text-destructive">
          Couldn&apos;t load OpenRouter&apos;s speech models. Check the OpenRouter key under Providers.
        </p>
      </Field>
    )
  return (
    <>
      <Field icon={Boxes} label="Model">
        <Select value={value.model || undefined} onValueChange={(model) => onChange({ model, voice: '' })} disabled={loading}>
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
          <Select value={value.voice || undefined} onValueChange={(voice) => onChange({ voice })} disabled={!value.model}>
            <SelectTrigger className="w-full" aria-label="Voice">
              <SelectValue placeholder={value.model ? 'Choose a voice' : 'Choose a model first'} />
            </SelectTrigger>
            <SelectContent>
              {voices.map((v) => (
                <SelectItem key={v} value={v}>
                  {v}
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

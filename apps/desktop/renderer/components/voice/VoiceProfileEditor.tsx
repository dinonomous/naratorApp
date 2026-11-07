import {
  Blend,
  Boxes,
  ChevronDown,
  CircleAlert,
  Cloud,
  Cpu,
  Gauge,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Server,
  SlidersHorizontal,
  Spline,
  Square,
  Timer,
  type LucideIcon,
} from 'lucide-react'
import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/segmented'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useQuery } from '@/hooks/useQuery'
import { useClipPlayer, type ClipState } from '@/hooks/useClipPlayer'
import { emotionLook } from '@/lib/emotions'
import { getTrpc } from '@/lib/trpc'
import { cn } from '@/lib/utils'
import type { RouterOutputs } from '@/lib/trpcTypes'
// Import-free main modules: the voice list, defaults, limits, engine capabilities and pacing table are the backend's own.
import {
  DEFAULT_VOICE_PROFILE,
  KOKORO_VOICES,
  PROFILE_ENGINES,
  VOICE_LIMITS,
  describeVoice,
  profileProblem,
  type ProfileEngine,
  type VoiceProfile,
} from '~/features/tts/voiceProfile'
import { ENGINE_META } from '~/features/tts/engines/meta'
import { DEFAULT_LANGUAGE, getLanguage } from '~/shared/language'
import { EMOTIONS, PACING, type EmotionPacing, type PacingEmotion } from '~/features/narration/pacing.config'

const ENGINE_ICON: Record<ProfileEngine, LucideIcon> = { kokoro: Cpu, openrouter: Cloud }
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

/**
 * The narrator's voice. What most people change (engine, voice, speed) is all that shows; pauses, the voice mix
 * and per-emotion pacing sit behind "Fine-tune". Sections follow what the engine can DO (ENGINE_META), never its
 * name. Controlled: the parent saves. Every play button speaks the UNSAVED draft.
 */
export function VoiceProfileEditor({
  value,
  onChange,
  disabled,
}: {
  value: VoiceProfile
  onChange: (next: VoiceProfile) => void
  disabled?: boolean
}) {
  const player = useClipPlayer()
  const canBlend = ENGINE_META[value.engine].blend
  const blend = canBlend && value.kokoro.mix
  // A clip voiced with the old settings stops the moment one changes, so the next ▶ is always the current draft.
  const draftKey = JSON.stringify(value)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => player.stop(), [draftKey])
  const set = (patch: Partial<VoiceProfile>) => onChange({ ...value, ...patch })
  const setKokoro = (patch: Partial<VoiceProfile['kokoro']>) => set({ kokoro: { ...value.kokoro, ...patch } })
  const setEmotion = (emotion: PacingEmotion, row: EmotionPacing) => set({ emotions: { ...value.emotions, [emotion]: row } })
  const problem = profileProblem(value, getLanguage(DEFAULT_LANGUAGE))
  const canSpeak = !problem
  const preview = (emotion: PacingEmotion) =>
    player.toggle(emotion, async () => (await getTrpc().tts.preview.mutate({ profile: value, emotion })).url)

  const listen = <PlayButton state={player.stateOf('neutral')} onClick={() => preview('neutral')} disabled={!canSpeak} label="Listen" />

  return (
    <fieldset disabled={disabled} className="max-w-2xl space-y-4 disabled:opacity-60">
      <Field icon={Server} label="Engine">
        <div role="radiogroup" aria-label="Engine" className="grid grid-cols-2 gap-2">
          {PROFILE_ENGINES.map((id) => {
            const Icon = ENGINE_ICON[id]
            const selected = value.engine === id
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => set({ engine: id })}
                className={cn(
                  'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
                  selected ? 'border-primary shadow-sm' : 'hover:bg-fill',
                )}
              >
                <Icon className={cn('mt-0.5 size-4 shrink-0', selected ? 'text-primary' : 'text-muted-foreground')} />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-primary">{ENGINE_META[id].name}</span>
                  <span className="block text-[12px] text-muted-foreground">{ENGINE_META[id].note}</span>
                </span>
              </button>
            )
          })}
        </div>
      </Field>

      {value.engine === 'kokoro' ? (
        <Field icon={Mic} label="Voice">
          <div className="flex gap-2">
            <VoiceSelect label="Voice" value={value.kokoro.baseVoice} onChange={(baseVoice) => setKokoro({ baseVoice })} />
            {listen}
          </div>
        </Field>
      ) : (
        <OpenRouterVoice
          value={value.openrouter}
          onChange={(patch) => set({ openrouter: { ...value.openrouter, ...patch } })}
          listen={listen}
          problem={problem}
        />
      )}

      <Field icon={Gauge} label="Speed" hint="The whole narration: 1.5× makes the video about a third shorter.">
        <Range
          label="Speed"
          value={value.speed}
          range={VOICE_LIMITS.speed}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(speed) => set({ speed })}
        />
      </Field>

      <details className="group rounded-xl border">
        <summary className="flex cursor-pointer list-none items-center gap-2.5 rounded-xl px-3 py-2.5 outline-none select-none hover:bg-fill focus-visible:ring-2 focus-visible:ring-ring/60 [&::-webkit-details-marker]:hidden">
          <SlidersHorizontal className="size-4 text-muted-foreground" />
          <span className="text-[13px] font-medium text-primary">Fine-tune</span>
          <span className="truncate text-[12px] text-muted-foreground">Pauses{canBlend && ', voice mix'} and each emotion&apos;s pace</span>
          <ChevronDown className="ml-auto size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-4 border-t p-3">
          <Field icon={Timer} label="Pauses" hint="The beat before weighty lines. 0 removes them.">
            <Range
              label="Pauses"
              value={value.pause}
              range={VOICE_LIMITS.pause}
              step={0.1}
              format={(v) => `${v.toFixed(1)}×`}
              onChange={(pause) => set({ pause })}
            />
          </Field>
          {canBlend && (
            <Field
              icon={Blend}
              label="Voice mix"
              hint={blend ? undefined : 'Every line in the main voice; emotion shapes only pace and pauses.'}
            >
              <Segmented
                label="Voice mix"
                value={value.kokoro.mix ? 'on' : 'off'}
                options={MIX_OPTIONS}
                onChange={(id) => setKokoro({ mix: id === 'on' })}
                disabled={disabled}
              />
            </Field>
          )}
          {blend && (
            <>
              <Field icon={Mic} label="Emotion voice" hint="Charged lines lean toward this voice.">
                <VoiceSelect
                  label="Emotion voice"
                  value={value.kokoro.emotionVoice}
                  onChange={(emotionVoice) => setKokoro({ emotionVoice })}
                />
              </Field>
              <Field icon={Spline} label="Mix curve" hint="Lower reaches the emotion voice sooner.">
                <Range
                  label="Mix curve"
                  value={value.kokoro.blendPower}
                  range={VOICE_LIMITS.blendPower}
                  step={0.1}
                  format={(v) => v.toFixed(1)}
                  onChange={(blendPower) => setKokoro({ blendPower })}
                />
              </Field>
            </>
          )}

          <div role="table" aria-label="Pacing per emotion" className="space-y-0.5 pt-1">
            <div
              role="row"
              className={cn(
                'grid items-center gap-3 px-1.5 pb-1 text-[11px] text-muted-foreground',
                blend ? 'grid-cols-[7rem_1fr_1fr_1fr_4rem]' : 'grid-cols-[7rem_1fr_1fr_4rem]',
              )}
            >
              <span role="columnheader">Emotion</span>
              <ColumnHead icon={Gauge} label="Pace" />
              <ColumnHead icon={Timer} label="Pause" />
              {blend && <ColumnHead icon={Blend} label="Voice lean" />}
              <span />
            </div>
            {EMOTIONS.map((emotion) => (
              <EmotionRow
                key={emotion}
                emotion={emotion}
                row={value.emotions[emotion]}
                blend={blend}
                play={
                  <PlayButton
                    compact
                    state={player.stateOf(emotion)}
                    onClick={() => preview(emotion)}
                    disabled={!canSpeak}
                    label={`Hear ${emotion}`}
                  />
                }
                onChange={(row) => setEmotion(emotion, row)}
              />
            ))}
          </div>
          {JSON.stringify(value) !== JSON.stringify(DEFAULT_VOICE_PROFILE) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => onChange(structuredClone(DEFAULT_VOICE_PROFILE))}
            >
              <RotateCcw />
              Reset everything to the original voice
            </Button>
          )}
        </div>
      </details>
    </fieldset>
  )
}

/** An emotion's pace at full intensity (its speed curve's end), the one number a person can hear. */
function peakSpeed(row: EmotionPacing): number {
  const raw = row.speed.base + row.speed.slope
  return row.speed.slope >= 0 ? Math.min(row.speed.limit, raw) : Math.max(row.speed.limit, raw)
}
/** Moves the whole speed curve so its peak lands on `peak`: the curve's shape is kept, only its level changes. */
function withPeakSpeed(row: EmotionPacing, peak: number): EmotionPacing {
  const delta = peak - peakSpeed(row)
  return { ...row, speed: { base: row.speed.base + delta, slope: row.speed.slope, limit: row.speed.limit + delta } }
}
/** The pre-roll pause at full intensity, before the overall pause coefficient. */
function peakPause(row: EmotionPacing): number {
  return row.pause ? Math.min(PACING.pauseCap, row.pause.base + row.pause.slope) : 0
}
/** Scales the pause curve to `seconds` at full intensity; an emotion with none gets one that grows from zero. */
function withPeakPause(row: EmotionPacing, seconds: number): EmotionPacing {
  if (seconds <= 0) return { ...row, pause: null }
  const k = row.pause && peakPause(row) > 0 ? seconds / peakPause(row) : 0
  return {
    ...row,
    pause: row.pause && k ? { ...row.pause, base: row.pause.base * k, slope: row.pause.slope * k } : { from: 0, base: 0, slope: seconds },
  }
}

function EmotionRow({
  emotion,
  row,
  blend,
  play,
  onChange,
}: {
  emotion: PacingEmotion
  row: EmotionPacing
  blend: boolean
  play: React.ReactNode
  onChange: (row: EmotionPacing) => void
}) {
  const original = DEFAULT_VOICE_PROFILE.emotions[emotion]
  const { color, icon: Icon } = emotionLook(emotion)
  return (
    <div
      role="row"
      className={cn(
        'grid items-center gap-3 rounded-lg px-1.5 py-1 hover:bg-fill',
        blend ? 'grid-cols-[7rem_1fr_1fr_1fr_4rem]' : 'grid-cols-[7rem_1fr_1fr_4rem]',
      )}
    >
      <span role="rowheader" className="flex items-center gap-2 text-[13px] capitalize">
        <span
          className="grid size-6 shrink-0 place-items-center rounded-md"
          style={{ color, backgroundColor: `color-mix(in oklch, ${color} 14%, transparent)` }}
        >
          <Icon className="size-3.5" />
        </span>
        {emotion}
      </span>
      <Range
        slim
        label={`${emotion} pace`}
        value={peakSpeed(row)}
        range={VOICE_LIMITS.emotionSpeed}
        step={0.01}
        format={(v) => `${v.toFixed(2)}×`}
        onChange={(v) => onChange(withPeakSpeed(row, v))}
      />
      <Range
        slim
        label={`${emotion} pause`}
        value={peakPause(row)}
        range={[0, PACING.pauseCap]}
        step={0.01}
        format={(v) => (v ? `${v.toFixed(2)}s` : 'none')}
        onChange={(v) => onChange(withPeakPause(row, v))}
      />
      {blend && (
        <Range
          slim
          label={`${emotion} voice lean`}
          value={row.tension}
          range={VOICE_LIMITS.tension}
          step={0.01}
          format={(v) => (v > 0 ? `+${v.toFixed(2)}` : v.toFixed(2))}
          onChange={(tension) => onChange({ ...row, tension })}
        />
      )}
      <div className="flex justify-end">
        {play}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className={cn('size-7 text-muted-foreground', JSON.stringify(row) === JSON.stringify(original) && 'invisible')}
          onClick={() => onChange(structuredClone(original))}
          aria-label={`Reset ${emotion}`}
          title="Back to the original"
        >
          <RotateCcw />
        </Button>
      </div>
    </div>
  )
}

/** Play / stop, with a spinner while a preview is being voiced. `compact` is the icon-only version for table rows. */
function PlayButton({
  state,
  onClick,
  disabled,
  label,
  compact,
}: {
  state: ClipState
  onClick: () => void
  disabled?: boolean
  label: string
  compact?: boolean
}) {
  const Icon = state === 'loading' ? Loader2 : state === 'playing' ? Square : Play
  const icon = <Icon className={cn(state === 'loading' ? 'animate-spin' : 'fill-current', compact && 'size-3')} />
  if (compact)
    return (
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={cn('size-7', state !== 'idle' && 'text-brand')}
        onClick={onClick}
        disabled={disabled}
        aria-label={state === 'playing' ? 'Stop' : label}
      >
        {icon}
      </Button>
    )
  return (
    <Button
      type="button"
      variant="secondary"
      className={cn('shrink-0', state !== 'idle' && 'text-brand')}
      onClick={onClick}
      disabled={disabled}
    >
      {icon}
      {state === 'playing' ? 'Stop' : label}
    </Button>
  )
}

type SpeechModels = RouterOutputs['tts']['speechModels']

/** Model and voice for OpenRouter, from its speech catalog: only models with named voices, and a voice is required. */
function OpenRouterVoice({
  value,
  onChange,
  listen,
  problem,
}: {
  value: VoiceProfile['openrouter']
  onChange: (patch: Partial<VoiceProfile['openrouter']>) => void
  listen: React.ReactNode
  problem: string | null
}) {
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

/** A label (with its icon) and its control, so every row lines up on one edge. `error` replaces the hint. */
export function Field({
  icon: Icon,
  label,
  hint,
  error,
  children,
}: {
  icon: LucideIcon
  label: string
  hint?: string
  error?: string | null
  children: React.ReactNode
}) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 text-[13px]">
      <span className="flex h-8 items-center gap-2 text-muted-foreground">
        <Icon className="size-3.5 shrink-0" />
        {label}
      </span>
      <div className="min-w-0 space-y-1">
        {children}
        {error ? (
          <p className="flex items-center gap-1.5 text-[12px] text-destructive">
            <CircleAlert className="size-3.5 shrink-0" />
            {error}
          </p>
        ) : (
          hint && <p className="text-[12px] text-muted-foreground">{hint}</p>
        )}
      </div>
    </div>
  )
}

function ColumnHead({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <span role="columnheader" className="flex items-center gap-1.5">
      <Icon className="size-3" />
      {label}
    </span>
  )
}

/** A slider with its value beside it; `slim` is the table-cell size. */
export function Range({
  label,
  value,
  range: [min, max],
  step,
  format,
  onChange,
  slim,
}: {
  label: string
  value: number
  range: readonly [number, number]
  step: number
  format: (v: number) => string
  onChange: (v: number) => void
  slim?: boolean
}) {
  return (
    <div className={cn('flex items-center', slim ? 'gap-2' : 'h-8 gap-3')}>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full min-w-0 cursor-pointer accent-primary disabled:cursor-not-allowed"
      />
      <span
        className={cn('shrink-0 text-right font-mono tabular-nums', slim ? 'w-11 text-[11px] text-muted-foreground' : 'w-12 text-[12px]')}
      >
        {format(value)}
      </span>
    </div>
  )
}

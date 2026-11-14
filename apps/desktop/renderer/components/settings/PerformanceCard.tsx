import { Gauge, Leaf, Zap } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { LoadingState } from '@/components/ui/empty-state'
import { Segmented } from '@/components/ui/segmented'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Performance = RouterOutputs['settings']['performance']
type Mode = Performance['mode']

const ICONS = { quiet: Leaf, balanced: Gauge, fast: Zap } as const

/** How each mode spends the machine, in the words of what the user will notice. */
const HOW: Record<Mode, (slots: number) => string> = {
  quiet: (n) => `Up to ${n} clip${n === 1 ? '' : 's'} at a time, at the lowest priority, with longer pauses on the GPU.`,
  balanced: (n) => `Up to ${n} clips at a time, at below-normal priority.`,
  fast: (n) => `Up to ${n} clips at a time, at normal priority, with no pauses on the GPU.`,
}

/**
 * Settings → Performance (main/shared/settings/performance.ts): one app-wide choice for local models, voice synthesis and rendering. The slot counts come from main because they follow this machine's cores.
 */
export function PerformanceCard() {
  const { data, setData } = useQuery<Performance | null>(() => getTrpc().settings.performance.query(), [], null)

  if (!data) return <LoadingState shape="rows" count={1} />

  const choose = async (mode: Mode) => {
    const before = data.mode
    setData({ ...data, mode })
    try {
      await getTrpc().settings.setPerformance.mutate({ mode })
    } catch (err) {
      setData({ ...data, mode: before })
      reportError('Could not change the performance mode', err)
    }
  }

  const selected = data.modes.find((m) => m.id === data.mode) ?? data.modes[0]
  return (
    <Card>
      <CardContent className="space-y-3">
        <Segmented
          label="Performance mode"
          value={data.mode}
          options={data.modes.map((m) => ({ id: m.id, label: m.label, icon: ICONS[m.id] }))}
          onChange={choose}
        />
        <div className="space-y-0.5">
          <p>{selected.summary}</p>
          <p className="text-muted-foreground">
            {HOW[selected.id](selected.ffmpegSlots)} Voice synthesis: up to {selected.ttsWorkers} tasks; CPU models: up to{' '}
            {selected.cpuThreads} threads. Applies to new tasks. A running model pass or FFmpeg process finishes with its current settings.
          </p>
        </div>
      </CardContent>
    </Card>
  )
}

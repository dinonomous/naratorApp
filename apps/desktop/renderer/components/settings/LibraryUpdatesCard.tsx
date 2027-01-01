import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { LoadingState } from '@/components/ui/empty-state'
import { Segmented } from '@/components/ui/segmented'
import { useQuery } from '@/hooks/useQuery'
import { ago } from '@/lib/ago'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Updates = RouterOutputs['libraryUpdates']['get']

const STATES = [
  { id: 'off', label: 'Off' },
  { id: 'on', label: 'On' },
] as const

/** Settings → Library updates: the chapter poller switch, background/tray mode, and start at login. */
export function LibraryUpdatesCard() {
  const { data, setData, loading, refetch } = useQuery<Updates | null>(() => getTrpc().libraryUpdates.get.query(), [], null)
  const [checking, setChecking] = useState(false)

  // Keep "Last checked" current while a background tick runs with this page open.
  useEffect(() => {
    const sub = getTrpc().series.syncEvents.subscribe(undefined, {
      onData: () => {
        void refetch()
      },
      onError: (err) => reportError('Chapter sync stream', err, { toast: false }),
    })
    return () => sub.unsubscribe()
  }, [refetch])

  if (loading || !data) return <LoadingState shape="rows" count={2} />

  const update = async (patch: Partial<Pick<Updates, 'autoCheck' | 'keepRunning' | 'startAtLogin' | 'pauseOnBattery'>>) => {
    const before = data
    setData({ ...data, ...patch })
    try {
      setData(await getTrpc().libraryUpdates.set.mutate(patch))
    } catch (err) {
      setData(before)
      reportError('Could not save update settings', err)
    }
  }

  const checkNow = async () => {
    setChecking(true)
    try {
      const result = await getTrpc().libraryUpdates.checkNow.mutate()
      const attempted = result.checked + result.failed
      if (result.busy) {
        toast.success('A check is already running')
      } else if (attempted === 0) {
        toast.success('No watched series to check')
      } else {
        const parts: string[] = []
        if (result.newChapters > 0) parts.push(`${result.newChapters} new chapter(s)`)
        else if (result.checked > 0) parts.push('up to date')
        if (result.failed > 0) parts.push(`${result.failed} failed`)
        const message = `Checked ${attempted} series — ${parts.join(', ')}`
        if (result.failed > 0) toast.error(message)
        else toast.success(message)
      }
      await refetch()
    } catch (err) {
      reportError('Check for new chapters failed', err)
    } finally {
      setChecking(false)
    }
  }

  return (
    <Card>
      <CardContent className="divide-y">
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <div className="min-w-0 flex-1">
            <div className="font-medium text-primary">Check for new chapters</div>
            <p className="text-xs text-muted-foreground">
              Checks followed series every few hours and adds new chapters to their list. It never downloads images or starts rendering.
            </p>
          </div>
          <Segmented
            label="Check for new chapters"
            value={data.autoCheck ? 'on' : 'off'}
            options={STATES}
            onChange={(value) => void update({ autoCheck: value === 'on' })}
          />
        </div>

        <label className="flex items-start gap-2.5 py-3">
          <Checkbox
            checked={data.keepRunning}
            disabled={!data.trayAvailable}
            onCheckedChange={(v) => void update({ keepRunning: v === true })}
            className="mt-0.5"
          />
          <span>
            <span className="block font-medium text-primary">Keep running in the background</span>
            <span className="text-xs text-muted-foreground">
              {data.trayAvailable
                ? `Closing the window leaves Narrator in the ${data.platform === 'linux' ? 'system tray' : 'tray'} so checks continue. Turn off to quit when the window closes.`
                : 'No system tray is available in this desktop session, so background mode cannot be enabled here.'}
            </span>
          </span>
        </label>

        {data.keepRunning && (
          <label className="flex items-start gap-2.5 py-3">
            <Checkbox
              checked={data.startAtLogin}
              disabled={!data.canStartAtLogin}
              onCheckedChange={(v) => void update({ startAtLogin: v === true })}
              className="mt-0.5"
            />
            <span>
              <span className="block font-medium text-primary">Start at login</span>
              <span className="text-xs text-muted-foreground">
                {data.canStartAtLogin
                  ? 'Launches hidden in the tray when you sign in.'
                  : 'Available in an installed build (a development run is not registered as a startup app).'}
              </span>
            </span>
          </label>
        )}

        {data.startAtLoginProblem && <p className="py-3 text-xs text-destructive">{data.startAtLoginProblem}</p>}

        {data.autoCheck && (
          <label className="flex items-start gap-2.5 py-3">
            <Checkbox
              checked={data.pauseOnBattery}
              onCheckedChange={(v) => void update({ pauseOnBattery: v === true })}
              className="mt-0.5"
            />
            <span>
              <span className="block font-medium text-primary">Pause on battery</span>
              <span className="text-xs text-muted-foreground">Skips background checks while the computer is running on battery power.</span>
            </span>
          </label>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-3">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            {data.lastCheckedAtMs ? `Last checked ${ago(data.lastCheckedAtMs)}.` : 'No check has run yet.'} Checks run one series at a time;
            a failure shows on that series&apos; Chapters page.
          </p>
          <Button size="sm" variant="ghost" disabled={checking} onClick={() => void checkNow()}>
            {checking ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Check now
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

import { useEffect, useState } from 'react'
import { reportError } from '@/lib/report'
import { Loader2, Monitor } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useAccountStatus } from '@/hooks/useAccountStatus'

type DeviceInfo = RouterOutputs['account']['devices'][number]

/** Settings → Account: email/plan, devices (with Remove), sign out, and the unencrypted-storage warning. */
export function AccountCard() {
  const [status, setStatus] = useAccountStatus()
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null)
  const [busy, setBusy] = useState(false)

  const loadDevices = () => {
    getTrpc()
      .account.devices.query()
      .then(setDevices)
      .catch((err) => {
        reportError('Could not load your devices', err)
        setDevices(null)
      })
  }

  useEffect(() => {
    if (status?.state === 'signed_in') loadDevices()
    else setDevices(null)
  }, [status?.state])

  const run = async (action: () => Promise<unknown>, errorLabel: string) => {
    setBusy(true)
    try {
      await action()
    } catch (err) {
      toast.error(errorLabel, { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  if (!status) return null

  return (
    <Card>
      <CardContent className="space-y-3 divide-y">
        {status.state === 'signed_in' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
              <div>
                <p className="font-medium text-primary">{status.email}</p>
                <p className="text-[12px] text-muted-foreground">Plan: {status.plan}</p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => run(() => getTrpc().account.logout.mutate(), 'Sign out failed')}
              >
                Sign out
              </Button>
            </div>
            <div className="divide-y pt-1">
              {(devices ?? []).map((device) => (
                <div key={device.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="flex min-w-0 items-center gap-2 text-[13px]">
                    <Monitor className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate">{device.name}</span>
                    {device.id === status.deviceId && <span className="text-muted-foreground">(this device)</span>}
                  </span>
                  {device.id !== status.deviceId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await getTrpc().account.removeDevice.mutate({ id: device.id })
                          loadDevices()
                        }, `Couldn't remove ${device.name}`)
                      }
                    >
                      Remove
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {status.state === 'signed_out' && (
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] text-muted-foreground">Not signed in.</p>
            <Button size="sm" disabled={busy} onClick={() => run(() => getTrpc().account.login.mutate(), 'Sign-in failed')}>
              Sign in
            </Button>
          </div>
        )}

        {status.state === 'signing_in' && (
          <div className="flex items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Waiting for your browser…
            </p>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => run(() => getTrpc().account.reopenLogin.mutate(), 'Could not open the browser')}>
                Open browser again
              </Button>
              <Button size="sm" variant="secondary" onClick={() => run(() => getTrpc().account.cancelLogin.mutate(), 'Could not cancel')}>
                Cancel
              </Button>
            </div>
          </div>
        )}

        {status.state === 'offline' && (
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] text-muted-foreground">Can&apos;t reach Narator&apos;s servers.</p>
            <Button size="sm" disabled={busy} onClick={() => run(() => getTrpc().account.retry.mutate(), 'Still offline')}>
              Retry
            </Button>
          </div>
        )}

        {status.state === 'not_invited' && (
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] text-muted-foreground">Waiting for your beta invite.</p>
            <Button size="sm" disabled={busy} onClick={() => run(() => getTrpc().account.retry.mutate(), 'Not invited yet')}>
              Check again
            </Button>
          </div>
        )}

        {status.state === 'device_limit' && (
          <div className="space-y-2">
            <p className="text-[13px] text-muted-foreground">Remove a device to finish signing in.</p>
            {status.devices.map((device) => (
              <div key={device.id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2">
                <span className="truncate text-[13px]">{device.name}</span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => run(() => getTrpc().account.removeDevice.mutate({ id: device.id }), `Couldn't remove ${device.name}`)}
                >
                  Remove
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-start justify-between gap-3 pt-3">
          <div className="space-y-1">
            <Label htmlFor="telemetry-toggle" className="text-[13px]">
              Usage analytics
            </Label>
            <p className="text-xs text-muted-foreground">
              Sends counts, durations and model names — never your content. See{' '}
              <span className="font-mono">{status.webUrl}/privacy</span>.
            </p>
          </div>
          <Checkbox
            id="telemetry-toggle"
            checked={status.telemetryEnabled}
            disabled={busy}
            onCheckedChange={(checked) =>
              run(async () => {
                const result = await getTrpc().account.setTelemetry.mutate(checked === true)
                setStatus((s) => (s ? { ...s, telemetryEnabled: result.telemetryEnabled } : s))
              }, 'Could not change usage analytics')
            }
          />
        </div>

        {status.refreshTokenEncrypted === false && (
          <p className="pt-3 text-xs text-warning">
            No OS keyring is available, so your sign-in is stored as plain text in app.db — the same exposure a .env
            file has.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

import { useEffect, useRef, useState } from 'react'
import { Loader2, Monitor, ShieldAlert, Ticket, WifiOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { BrandMark } from '@/components/layout/BrandMark'
import { getTrpc } from '@/lib/trpc'
import { useAccountStatus, type AccountStatus } from '@/hooks/useAccountStatus'
type DeviceInfo = AccountStatus['devices'][number]

/**
 * Full-page sign-in screen shown from `_app` in place of the app when a
 * packaged build (or NARATOR_AUTH=on) is signed out. Subscribes to
 * `account.events` rather than polling — the same status feed Settings →
 * Account uses.
 */
export function AccountGate({ children }: { children: React.ReactNode }) {
  const [status] = useAccountStatus((err) => toast.error('Could not reach the account backend', { description: String(err) }))

  // First round trip still in flight: the same table colour the loading screen paints, so nothing flashes.
  if (!status) return <div className="h-dvh bg-table" />
  if (!status.authRequired || status.state === 'signed_in') return <>{children}</>
  // A stored token is being verified in the background: never show sign-in for someone already signed in.
  if (status.state === 'checking') return <CheckingScreen />
  return <SignInScreen status={status} />
}

/** Startup splash while the stored session is verified. Deliberately card-less so it hands over to the app without a pop. */
function CheckingScreen() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 6000)
    return () => clearTimeout(t)
  }, [])
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-6 bg-table p-4 text-center">
      <BrandMark className="size-14 animate-pulse" />
      <div>
        <h1 className="title-serif text-[20px]">Narator</h1>
        <p role="status" aria-live="polite" className="mt-1 text-[13px] text-muted-foreground">
          {slow ? 'Taking longer than usual. Still trying to reach the servers…' : 'Checking your sign-in…'}
        </p>
      </div>
      <div className="h-[3px] w-40 overflow-hidden rounded-full bg-border" aria-hidden="true">
        <div className="indeterminate-bar h-full w-1/3 rounded-full bg-brand" />
      </div>
    </div>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh items-center justify-center bg-table p-4">
      <div className="w-full max-w-sm rounded-2xl bg-background p-8 text-center shadow-sm">
        <BrandMark className="mx-auto mb-5 size-10" />
        {children}
      </div>
    </div>
  )
}

function SignInScreen({ status }: { status: AccountStatus }) {
  const primaryRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    primaryRef.current?.focus()
  }, [status.state])

  const [busy, setBusy] = useState(false)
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

  if (status.state === 'signing_in') {
    return (
      <Shell>
        <h1 className="title-serif text-[18px]">Sign in to Narator</h1>
        <p role="status" aria-live="polite" className="mt-2 flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Waiting for your browser…
        </p>
        {/* Not gated on `busy`: the sign-in click keeps it true until the browser flow ends, which is exactly when these are needed. */}
        <Button
          ref={primaryRef}
          className="mt-5 w-full"
          onClick={() => run(() => getTrpc().account.reopenLogin.mutate(), 'Could not open the browser')}
        >
          Open browser again
        </Button>
        <Button
          variant="secondary"
          className="mt-2 w-full"
          onClick={() => run(() => getTrpc().account.cancelLogin.mutate(), 'Could not cancel')}
        >
          Cancel
        </Button>
      </Shell>
    )
  }

  if (status.state === 'offline') {
    return (
      <Shell>
        <span className="mx-auto mb-2 grid size-9 place-items-center rounded-full border bg-card text-muted-foreground">
          <WifiOff className="size-4" aria-hidden="true" />
        </span>
        <h1 className="title-serif text-[18px]">Can&apos;t reach Narator&apos;s servers</h1>
        {status.error && <p className="mt-1 text-[12px] text-muted-foreground">{status.error}</p>}
        <Button
          ref={primaryRef}
          className="mt-5 w-full"
          disabled={busy}
          onClick={() => run(() => getTrpc().account.retry.mutate(), 'Still offline')}
        >
          Retry
        </Button>
      </Shell>
    )
  }

  if (status.state === 'device_limit') {
    return (
      <Shell>
        <h1 className="title-serif text-[18px]">Too many devices</h1>
        <p className="mt-1 text-[12px] text-muted-foreground">Narator allows 2 devices per account. Remove one to sign in here.</p>
        <ul className="mt-4 space-y-2 text-left">
          {status.devices.map((device) => (
            <DeviceRow key={device.id} device={device} busy={busy} setBusy={setBusy} />
          ))}
        </ul>
      </Shell>
    )
  }

  if (status.state === 'not_invited') {
    return (
      <Shell>
        <span className="mx-auto mb-2 grid size-9 place-items-center rounded-full border bg-card text-muted-foreground">
          <Ticket className="size-4" aria-hidden="true" />
        </span>
        <h1 className="title-serif text-[18px]">You&apos;re on the list</h1>
        <p className="mt-1 text-[12px] text-muted-foreground">
          Narrator is in closed beta. {status.email ? <>We&apos;ll email {status.email} when your invite is ready.</> : null}
        </p>
        <Button
          ref={primaryRef}
          className="mt-5 w-full"
          disabled={busy}
          onClick={() => run(() => getTrpc().account.retry.mutate(), 'Not invited yet')}
        >
          Check again
        </Button>
        <Button
          variant="secondary"
          className="mt-2 w-full"
          disabled={busy}
          onClick={() => run(() => getTrpc().account.openBetaPage.mutate(), 'Could not open the browser')}
        >
          Apply for the beta
        </Button>
        <Button
          variant="ghost"
          className="mt-2 w-full"
          disabled={busy}
          onClick={() => run(() => getTrpc().account.logout.mutate(), 'Could not sign out')}
        >
          Use a different account
        </Button>
      </Shell>
    )
  }

  // signed_out
  return (
    <Shell>
      <h1 className="title-serif text-[18px]">Sign in to Narator</h1>
      <p className="mt-1 text-[12px] text-muted-foreground">Your browser handles the sign-in; this window just waits.</p>
      {status.error && (
        <p role="alert" className="mt-3 flex items-center justify-center gap-1.5 text-[12px] text-destructive">
          <ShieldAlert className="size-3.5" aria-hidden="true" /> {status.error}
        </p>
      )}
      <Button
        ref={primaryRef}
        className="mt-5 w-full"
        disabled={busy}
        onClick={() => run(() => getTrpc().account.login.mutate(), 'Sign-in failed')}
      >
        Sign in with your browser
      </Button>
    </Shell>
  )
}

function DeviceRow({ device, busy, setBusy }: { device: DeviceInfo; busy: boolean; setBusy: (busy: boolean) => void }) {
  const remove = async () => {
    setBusy(true)
    try {
      await getTrpc().account.removeDevice.mutate({ id: device.id })
    } catch (err) {
      toast.error(`Couldn't remove ${device.name}`, { description: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2">
      <span className="flex min-w-0 items-center gap-2 text-[13px]">
        <Monitor className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="truncate">{device.name}</span>
      </span>
      <Button size="sm" variant="secondary" disabled={busy} onClick={remove}>
        Remove
      </Button>
    </li>
  )
}

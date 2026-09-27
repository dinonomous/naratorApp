import { useState } from 'react'
import { Check, KeyRound, Loader2, ShieldAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
// slots.ts, not the settings index: the index imports electron.
import { PROVIDER_LABELS, PROVIDERS, type Provider } from '~/shared/settings/slots'

type KeyStatus = RouterOutputs['settings']['get']['keys'][Provider]

function StatusBadge({ status }: { status: KeyStatus }) {
  if (status.unreadable) {
    return (
      <Badge variant="warning">
        <ShieldAlert className="size-3" /> can&apos;t decrypt — re-enter
      </Badge>
    )
  }
  if (!status.set) {
    return (
      <Badge variant="secondary">
        <X className="size-3" /> not set
      </Badge>
    )
  }
  return (
    <Badge variant={status.encrypted ? 'success' : 'warning'}>
      {status.encrypted ? <Check className="size-3" /> : <ShieldAlert className="size-3" />}
      {status.encrypted ? 'encrypted' : 'NOT encrypted'} · ••••{status.last4}
    </Badge>
  )
}

function ProviderRow({ provider, status, onChange }: { provider: Provider; status: KeyStatus; onChange: () => void }) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const label = PROVIDER_LABELS[provider]

  const run = async (action: () => Promise<unknown>, success?: string) => {
    setBusy(true)
    try {
      await action()
      if (success) toast.success(success)
      onChange()
    } catch (err) {
      toast.error(`${label}: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const save = () =>
    run(async () => {
      await getTrpc().settings.setApiKey.mutate({ provider, key: draft })
      setDraft('')
    }, `${label} key saved`)

  // Gemini's model list needs the key, so loading it is a real check. The
  // other two list publicly, so the same call would prove nothing about the key.
  const check = () =>
    run(async () => {
      const models = await getTrpc().settings.models.query({ provider, refresh: true })
      toast.success(`${label} accepted the key — ${models.length} models`)
    })

  return (
    <div className="flex flex-wrap items-center gap-3 py-3">
      <div className="w-28 shrink-0 font-medium text-primary">{label}</div>
      <StatusBadge status={status} />
      <form
        className="ml-auto flex min-w-0 flex-1 items-center gap-2 sm:max-w-md"
        onSubmit={(e) => {
          e.preventDefault()
          if (draft.trim()) save()
        }}
      >
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={status.set ? 'Paste a new key to replace it' : `Paste your ${label} API key`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="h-8 font-mono text-xs"
        />
        <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />} Save
        </Button>
        {provider === 'gemini' && status.set && (
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={check}>
            Check key
          </Button>
        )}
        {status.set && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => run(() => getTrpc().settings.clearApiKey.mutate({ provider }), `${label} key removed`)}
          >
            Remove
          </Button>
        )}
      </form>
    </div>
  )
}

/** One row per provider. Keys go in; only their status and last four characters come back. */
export function ProvidersCard({ keys, onChange }: { keys: Record<Provider, KeyStatus>; onChange: () => void }) {
  const unencrypted = PROVIDERS.some((p) => keys[p].set && !keys[p].encrypted)
  return (
    <Card>
      <CardContent className="divide-y">
        {PROVIDERS.map((provider) => (
          <ProviderRow key={provider} provider={provider} status={keys[provider]} onChange={onChange} />
        ))}
        {unencrypted && (
          <p className="pt-3 text-xs text-warning">
            No OS keyring is available, so keys marked NOT encrypted are stored as plain text in app.db — the
            same exposure a .env file has.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

import { useCallback, useEffect, useState } from 'react'
import { Check, Loader2, Pencil, Plug, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
// Specs are data only (no electron, no ~ inside them) — the same registry main uses.
import { CONNECTOR_IDS, CONNECTOR_SPECS } from '~/features/connectors/specs'
import type { ConnectorSpec } from '~/features/connectors/types'
import { CredentialFields, credentialProblems, hasCredentialDraft } from './CredentialsFields'
import { ConnectorWalkthrough } from './ConnectorWalkthrough'

type ListResult = RouterOutputs['connectors']['list']
type ConnectionView = ListResult['connections'][number]
type AppView = ListResult['apps'][string]

function StatusBadge({ status }: { status: ConnectionView['status'] }) {
  if (status === 'active')
    return (
      <Badge variant="success">
        <Check className="size-3" /> connected
      </Badge>
    )
  if (status === 'needs_reauth') return <Badge variant="warning">needs reconnect</Badge>
  return <Badge variant="secondary">{status}</Badge>
}

/** Quick credential editor — same fields, validation and save mutation as the walkthrough's step 2. */
function EditCredentialsDialog({
  open,
  onOpenChange,
  spec,
  app,
  onChanged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  spec: ConnectorSpec
  app: AppView
  onChanged: () => Promise<void>
}) {
  const [values, setValues] = useState<Record<string, string>>({})
  const [showErrors, setShowErrors] = useState(false)
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setValues({})
    setShowErrors(false)
    setError(null)
  }, [open])

  const save = async () => {
    setShowErrors(true)
    if (credentialProblems(spec, values, app.fields).length > 0 || !hasCredentialDraft(spec, values)) return
    setBusy('save')
    setError(null)
    try {
      await getTrpc().connectors.setAppCredentials.mutate({ connectorId: spec.id, values })
      setValues({})
      await onChanged()
      toast.success(`${spec.label} credentials saved`)
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const remove = async () => {
    setBusy('remove')
    setError(null)
    try {
      await getTrpc().connectors.clearAppCredentials.mutate({ connectorId: spec.id })
      await onChanged()
      toast.success(`${spec.label} credentials removed`)
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{spec.label} app credentials</DialogTitle>
          <DialogDescription>Stored on this computer. Leave a field blank to keep its saved value.</DialogDescription>
        </DialogHeader>
        <CredentialFields spec={spec} statuses={app.fields} values={values} onChange={setValues} showErrors={showErrors} />
        {error && (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          {app.fields.some((f) => f.set) && (
            <Button size="sm" variant="ghost" className="mr-auto" disabled={busy !== null} onClick={remove}>
              {busy === 'remove' ? <Loader2 className="size-4 animate-spin" /> : null} Remove credentials
            </Button>
          )}
          <Button size="sm" disabled={busy !== null || !hasCredentialDraft(spec, values)} onClick={save}>
            {busy === 'save' ? <Loader2 className="size-4 animate-spin" /> : null} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PlatformCard({
  spec,
  app,
  connections,
  onChanged,
}: {
  spec: ConnectorSpec
  app: AppView
  connections: ConnectionView[]
  onChanged: () => Promise<void>
}) {
  const [walkOpen, setWalkOpen] = useState(false)
  const [walkStart, setWalkStart] = useState(0)
  const [credOpen, setCredOpen] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)

  const openWalkthrough = (startStep = 0) => {
    setWalkStart(startStep)
    setWalkOpen(true)
  }
  const unencrypted = app.fields.some((f) => f.set && !f.encrypted)

  const disconnect = async (id: number) => {
    setBusyId(id)
    try {
      await getTrpc().connectors.disconnect.mutate({ connectionId: id })
      await onChanged()
      toast.success(`${spec.label} disconnected`)
    } catch (err) {
      reportError(`${spec.label} disconnect`, err)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {spec.label}
          {app.configured && (
            <Badge variant="success">
              <Check className="size-3" /> app configured
            </Badge>
          )}
          {connections.some((c) => c.status === 'active') && <Badge variant="success">connected</Badge>}
        </CardTitle>
        <CardDescription>{spec.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {connections.length > 0 && (
          <div className="divide-y rounded-lg border">
            {connections.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                <span className="font-medium text-primary">{c.label}</span>
                <span className="font-mono text-[11px] text-muted-foreground">{c.remoteId}</span>
                <StatusBadge status={c.status} />
                {c.status === 'needs_reauth' && (
                  <Button size="sm" variant="secondary" onClick={() => openWalkthrough(2)}>
                    Reconnect
                  </Button>
                )}
                <Button size="sm" variant="ghost" className="ml-auto" disabled={busyId !== null} onClick={() => disconnect(c.id)}>
                  {busyId === c.id ? <Loader2 className="size-4 animate-spin" /> : <Unplug className="size-4" />} Disconnect
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => openWalkthrough(0)}>
            <Plug className="size-4" />
            {app.configured && connections.length > 0 ? 'Walkthrough' : 'Set up'}
          </Button>
          <Button size="sm" variant="secondary" disabled={!app.configured} onClick={() => openWalkthrough(2)}>
            {connections.some((c) => c.status === 'active') ? 'Reconnect' : 'Connect'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setCredOpen(true)}>
            <Pencil className="size-4" /> Edit credentials
          </Button>
          <span className="text-xs text-muted-foreground">Re-run the guided setup anytime.</span>
        </div>
        {unencrypted && (
          <p className="text-xs text-warning">
            No OS keyring is available, so the saved app credentials are stored as plain text in app.db — the same exposure a .env file has.
          </p>
        )}
      </CardContent>

      <ConnectorWalkthrough
        open={walkOpen}
        onOpenChange={setWalkOpen}
        startStep={walkStart}
        spec={spec}
        app={app}
        connections={connections}
        onChanged={onChanged}
      />
      <EditCredentialsDialog open={credOpen} onOpenChange={setCredOpen} spec={spec} app={app} onChanged={onChanged} />
    </Card>
  )
}

/** Settings → Connectors. Compact cards; setup lives in the walkthrough dialog. */
export function ConnectorsCard() {
  const [data, setData] = useState<ListResult | null>(null)

  const load = useCallback(async () => {
    try {
      setData(await getTrpc().connectors.list.query())
    } catch (err) {
      reportError('Failed to load connectors', err)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (!data) return <p className="text-xs text-muted-foreground">Loading connectors…</p>

  return (
    <div className="space-y-3">
      {CONNECTOR_IDS.map((id) => (
        <PlatformCard
          key={id}
          spec={CONNECTOR_SPECS[id]}
          app={data.apps[id]}
          connections={data.connections.filter((c) => c.connectorId === id)}
          onChanged={load}
        />
      ))}
    </div>
  )
}

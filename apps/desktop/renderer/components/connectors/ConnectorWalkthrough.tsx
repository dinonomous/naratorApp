import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, CheckCircle2, ExternalLink, Loader2, ShieldCheck, X } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import type { ConnectorSpec } from '~/features/connectors/types'
import { CredentialFields, credentialProblems, hasCredentialDraft } from './CredentialsFields'

type ListResult = RouterOutputs['connectors']['list']
type AppView = ListResult['apps'][string]
type ConnectionView = ListResult['connections'][number]

const STEPS = ['How it works', 'App credentials', 'Connect account', 'Verify'] as const

interface VerifyInfo {
  remoteId: string
  accountLabel: string
  avatarUrl?: string
  longUploads?: string
}

/**
 * The guided setup dialog: setup steps -> credentials (validated) -> OAuth
 * connect -> live verify. Re-openable at any time from Settings → Connectors;
 * shares the credential fields + save mutation with the quick edit dialog.
 */
export function ConnectorWalkthrough({
  open,
  onOpenChange,
  spec,
  app,
  connections,
  onChanged,
  startStep = 0,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  spec: ConnectorSpec
  app: AppView
  connections: ConnectionView[]
  onChanged: () => Promise<void>
  startStep?: number
}) {
  const [step, setStep] = useState(startStep)
  const [values, setValues] = useState<Record<string, string>>({})
  const [showErrors, setShowErrors] = useState(false)
  const [busy, setBusy] = useState<'save' | 'verify' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [connectedNow, setConnectedNow] = useState(false)
  const [verified, setVerified] = useState<VerifyInfo | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [authUrl, setAuthUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)

  // Sync from main on open (an auth flow left open by an accidental close still surfaces until its 60s timeout).
  useEffect(() => {
    if (!open) return
    setStep(startStep)
    setValues({})
    setShowErrors(false)
    setBusy(null)
    setError(null)
    setConnectedNow(false)
    setVerified(null)
    setConnecting(false)
    setAuthUrl(null)
    setCopied(false)
    setConfirmClose(false)
    let alive = true
    getTrpc()
      .connectors.connectStatus.query({ connectorId: spec.id })
      .then((st) => {
        if (!alive) return
        if (st.status === 'pending') {
          setConnecting(true)
          setAuthUrl(st.authUrl)
        } else if (st.status === 'done') {
          setConnectedNow(true)
        } else if (st.status === 'error') {
          setError(st.error)
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, startStep, spec.id])

  const connection = connections.find((c) => c.status === 'active') ?? connections[0]
  const hasConnection = connection?.status === 'active' || connectedNow
  const canNext = !connecting && (step === 0 || (step === 1 && app.configured) || (step === 2 && hasConnection) || step === 3)

  const saveCredentials = async () => {
    setShowErrors(true)
    if (credentialProblems(spec, values, app.fields).length > 0 || !hasCredentialDraft(spec, values)) return
    setBusy('save')
    setError(null)
    try {
      await getTrpc().connectors.setAppCredentials.mutate({ connectorId: spec.id, values })
      setValues({})
      setShowErrors(false)
      await onChanged()
      toast.success(`${spec.label} credentials saved`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  const connect = async () => {
    setConnecting(true)
    setError(null)
    setAuthUrl(null)
    setCopied(false)
    try {
      const { authUrl: url } = await getTrpc().connectors.startConnect.mutate({ connectorId: spec.id })
      setAuthUrl(url)
    } catch (err) {
      setConnecting(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  // Poll while the browser flow is open: done stores the connection in main, error surfaces inline.
  useEffect(() => {
    if (!open || !connecting) return
    let stop = false
    const tick = async () => {
      try {
        const st = await getTrpc().connectors.connectStatus.query({ connectorId: spec.id })
        if (stop) return
        if (st.status === 'pending') {
          if (st.authUrl) setAuthUrl(st.authUrl)
        } else if (st.status === 'done') {
          stop = true
          setConnecting(false)
          setConnectedNow(true)
          setAuthUrl(null)
          await onChanged()
          toast.success(`${spec.label} connected`)
        } else if (st.status === 'error') {
          stop = true
          setConnecting(false)
          setError(st.error)
        }
      } catch (err) {
        if (stop) return
        stop = true
        setConnecting(false)
        setError(err instanceof Error ? err.message : String(err))
      }
    }
    void tick()
    const id = setInterval(() => {
      if (!stop) void tick()
    }, 1000)
    return () => {
      stop = true
      clearInterval(id)
    }
  }, [open, connecting, spec.id, spec.label, onChanged])

  /** Closing while the browser flow is live must be deliberate: warn, then abort the listener. */
  const requestClose = () => {
    if (connecting) {
      setConfirmClose(true)
      return
    }
    onOpenChange(false)
  }

  const confirmCloseNow = async () => {
    try {
      await getTrpc().connectors.cancelConnect.mutate({ connectorId: spec.id })
    } catch {
      // closing must work even if the cancel call fails; the 60s timeout also ends the flow
    }
    setConnecting(false)
    setAuthUrl(null)
    setError(null)
    setConfirmClose(false)
    onOpenChange(false)
  }

  const copyAuthLink = async () => {
    if (!authUrl) return
    try {
      await navigator.clipboard.writeText(authUrl)
      setCopied(true)
    } catch (err) {
      reportError('Copy sign-in link', err)
    }
  }

  const verify = async () => {
    if (!connection) return
    setBusy('verify')
    setError(null)
    try {
      const info = (await getTrpc().connectors.invoke.mutate({
        connectionId: connection.id,
        capability: 'validateConnection',
        input: {},
      })) as VerifyInfo
      setVerified(info)
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())}>
      <DialogContent
        className="sm:max-w-xl"
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <div className="flex items-start justify-between gap-3">
            <div>
              <DialogTitle>{spec.label} setup</DialogTitle>
              <DialogDescription>
                Step {step + 1} of {STEPS.length} · {STEPS[step]}
              </DialogDescription>
            </div>
            <Button size="sm" variant="ghost" className="size-7 shrink-0 p-0" aria-label="Close setup" onClick={requestClose}>
              <X className="size-4" />
            </Button>
          </div>
        </DialogHeader>

        <div className="flex gap-1" aria-hidden>
          {STEPS.map((s, i) => (
            <div key={s} className={`h-1 flex-1 rounded-full ${i <= step ? 'bg-brand' : 'bg-fill'}`} />
          ))}
        </div>

        <div className="min-h-56 space-y-3 text-[13px]">
          {step === 0 && (
            <>
              <p className="text-muted-foreground">
                You use your own Google Cloud project and OAuth client. Everything stays on this computer and talks to Google directly.
              </p>
              <ol className="list-decimal space-y-1.5 pl-5 text-xs text-foreground">
                {spec.setupSteps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    void getTrpc()
                      .connectors.openDocs.mutate({ connectorId: spec.id })
                      .catch((err) => reportError('Open developer console', err))
                  }
                >
                  <ExternalLink className="size-3" /> Open Google Cloud console
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    navigator.clipboard
                      .writeText(spec.docsUrl)
                      .then(() => toast.success('Link copied'))
                      .catch((err) => reportError('Copy link', err))
                  }
                >
                  Copy link
                </Button>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <p className="text-muted-foreground">
                Paste the credentials from your own developer app. They are stored on this computer and never sent to Narrator.
              </p>
              <CredentialFields spec={spec} statuses={app.fields} values={values} onChange={setValues} showErrors={showErrors} />
              {app.fields.some((f) => f.set && !f.encrypted) && (
                <p className="text-xs text-warning">No OS keyring is available, so saved credentials are stored as plain text in app.db.</p>
              )}
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy !== null || !hasCredentialDraft(spec, values)}
                  onClick={saveCredentials}
                >
                  {busy === 'save' ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />} Save &amp; validate
                </Button>
                {app.configured && (
                  <Badge variant="success">
                    <CheckCircle2 className="size-3" /> saved
                  </Badge>
                )}
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <p className="text-muted-foreground">
                {spec.label} opens in your browser. Sign in with the account you want to post from, approve the permissions, then come back
                here.
              </p>
              <Button size="sm" disabled={busy !== null || connecting || !app.configured} onClick={connect}>
                {connecting ? <Loader2 className="size-4 animate-spin" /> : null}
                {connecting ? 'Waiting for browser…' : hasConnection ? 'Reconnect account' : 'Connect account'}
              </Button>
              {!app.configured && <p className="text-xs text-warning">Save your app credentials in the previous step first.</p>}
              {connecting && authUrl && (
                <div className="space-y-2 rounded-lg border p-2.5 text-xs">
                  <p className="text-muted-foreground">
                    Browser didn&apos;t open, or you need it again? Copy this link into your browser to finish signing in.
                  </p>
                  <code className="block max-h-16 overflow-y-auto rounded-lg bg-fill px-2 py-1 font-mono text-[11px] break-all text-foreground">
                    {authUrl}
                  </code>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={copyAuthLink}>
                      {copied ? 'Copied' : 'Copy link'}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void getTrpc()
                          .connectors.openAuthUrl.mutate({ connectorId: spec.id })
                          .catch((err) => reportError('Open sign-in page', err))
                      }
                    >
                      <ExternalLink className="size-3" /> Open in browser
                    </Button>
                    <Button size="sm" variant="ghost" onClick={requestClose}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
              {connections.length > 0 && (
                <div className="space-y-1 rounded-lg border p-2">
                  {connections.map((c) => (
                    <div key={c.id} className="flex items-center gap-2 text-xs">
                      <span className="font-medium text-primary">{c.label}</span>
                      <Badge variant={c.status === 'active' ? 'success' : 'warning'}>
                        {c.status === 'active' ? 'connected' : c.status.replace('_', ' ')}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {step === 3 && (
            <>
              <p className="text-muted-foreground">Confirm the token really works and check what the connected channel can do.</p>
              <Button size="sm" variant="secondary" disabled={busy !== null || !connection || !hasConnection} onClick={verify}>
                {busy === 'verify' ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />} Verify connection
              </Button>
              {verified && (
                <div className="space-y-1 rounded-lg border p-3 text-xs">
                  <p className="flex items-center gap-1.5 font-medium text-primary">
                    <CheckCircle2 className="size-4 text-success" /> {verified.accountLabel}
                    <span className="font-mono text-[11px] text-muted-foreground">{verified.remoteId}</span>
                  </p>
                  {verified.longUploads && verified.longUploads !== 'allowed' && (
                    <p className="text-warning">This channel cannot upload videos over 15 minutes yet — verify it at youtube.com/verify.</p>
                  )}
                </div>
              )}
            </>
          )}

          {error && (
            <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          {confirmClose ? (
            <>
              <p className="mr-auto max-w-sm text-xs text-warning" role="alert">
                The browser page you opened will expire as soon as you close this. You&apos;ll need to click Connect again.
              </p>
              <Button size="sm" variant="ghost" onClick={() => setConfirmClose(false)}>
                Keep waiting
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void confirmCloseNow()}>
                Close &amp; expire link
              </Button>
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                disabled={step === 0 || connecting}
                onClick={() => {
                  setError(null)
                  setStep((s) => s - 1)
                }}
              >
                <ArrowLeft className="size-4" /> Back
              </Button>
              {step < STEPS.length - 1 ? (
                <Button
                  size="sm"
                  disabled={!canNext}
                  onClick={() => {
                    setError(null)
                    setStep((s) => s + 1)
                  }}
                >
                  Next <ArrowRight className="size-4" />
                </Button>
              ) : (
                <Button size="sm" onClick={requestClose}>
                  Done
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

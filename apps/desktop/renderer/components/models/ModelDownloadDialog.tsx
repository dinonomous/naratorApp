import { useEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { useModelStatus } from '@/hooks/useModelStatus'
import { getTrpc } from '@/lib/trpc'
import { closeModelDialog, getModelDialogOpen, openModelDialog, subscribeModelDialog } from './dialogState'

function formatMB(bytes: number): string {
  return `${Math.max(0, bytes / (1024 * 1024)).toFixed(0)} MB`
}

/**
 * First-run/update download dialog, mounted once app-wide from `_app.tsx`
 * (same level as AccountGate). Opens itself on a STATE TRANSITION into
 * `downloading`/`error`/`update_required` — not on every progress tick, so
 * "Continue in background" sticks until something actually changes.
 */
export function ModelDownloadDialog() {
  const status = useModelStatus()
  const open = useSyncExternalStore(subscribeModelDialog, getModelDialogOpen)
  const lastState = useRef<string | null>(null)

  useEffect(() => {
    if (!status || status.state === lastState.current) return
    lastState.current = status.state
    if (status.state === 'downloading' || status.state === 'error' || status.state === 'update_required') openModelDialog()
  }, [status])

  if (!status) return null
  const blocking = status.state === 'update_required'
  if (!blocking && status.state !== 'downloading' && status.state !== 'error') return null

  const totalSize = status.models.reduce((sum, m) => sum + m.size, 0)
  const totalReceived = status.models.reduce((sum, m) => sum + Math.min(m.received, m.size), 0)

  const retry = () =>
    getTrpc()
      .models.retry.mutate()
      .catch((err) => toast.error('Retry failed', { description: err instanceof Error ? err.message : String(err) }))

  return (
    <Dialog open={open} onOpenChange={(next) => !blocking && (next ? openModelDialog() : closeModelDialog())}>
      <DialogContent
        showCloseButton={!blocking}
        onEscapeKeyDown={(e) => blocking && e.preventDefault()}
        onInteractOutside={(e) => blocking && e.preventDefault()}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>
            {blocking ? 'Update required' : status.state === 'error' ? "Couldn't download models" : 'Downloading models'}
          </DialogTitle>
          <DialogDescription>
            {blocking && `This version of Narator is no longer supported. Update to keep using it.`}
            {status.state === 'error' && (status.error ?? 'Something went wrong.')}
            {status.state === 'downloading' && 'Narator downloads its local models once, the first time you sign in.'}
          </DialogDescription>
        </DialogHeader>

        {!blocking && (
          <div className="space-y-3">
            {status.models.map((m) => (
              <div key={m.name} className="space-y-1">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-foreground">
                    {m.name} <span className="font-mono text-[12px] text-muted-foreground">{m.version}</span>
                  </span>
                  <span className="text-muted-foreground">
                    {formatMB(m.received)} / {formatMB(m.size)}
                  </span>
                </div>
                <Progress value={m.size > 0 ? (Math.min(m.received, m.size) / m.size) * 100 : 0} />
                {m.status === 'error' && m.error && <p className="text-[12px] text-destructive">{m.error}</p>}
              </div>
            ))}
            {totalSize > 0 && status.models.length > 1 && (
              <p className="pt-1 text-[12px] text-muted-foreground">
                Total: {formatMB(totalReceived)} / {formatMB(totalSize)}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {blocking ? (
            <Button onClick={() => void getTrpc().models.openWebUrl.mutate()}>Get the latest version</Button>
          ) : status.state === 'error' ? (
            <Button onClick={retry}>Retry</Button>
          ) : (
            <Button variant="secondary" onClick={closeModelDialog}>
              Continue in background
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

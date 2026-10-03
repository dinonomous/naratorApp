import { useEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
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
 * closing it sticks until something actually changes.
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
  const failed = status.state === 'error'
  if (!blocking && status.state !== 'downloading' && !failed) return null

  // Models download one after another, so one bar over the combined bytes reads as a single download.
  const totalSize = status.models.reduce((sum, m) => sum + m.size, 0)
  const totalReceived = status.models.reduce((sum, m) => sum + Math.min(m.received, m.size), 0)
  const percent = totalSize > 0 ? Math.floor((totalReceived / totalSize) * 100) : 0
  const current =
    status.models.find((m) => m.status === 'error') ??
    status.models.find((m) => m.status === 'downloading' || m.status === 'verifying') ??
    status.models.find((m) => m.status === 'pending')
  const verb = current?.status === 'verifying' ? 'Checking' : 'Downloading'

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
        className="gap-0 overflow-hidden p-0 sm:max-w-md"
      >
        <div className="border-b bg-muted/60 px-5 py-3.5 pr-12">
          <DialogTitle className="text-[16px]">
            {blocking ? 'Update required' : failed ? "Couldn't download models" : 'Downloading models…'}
          </DialogTitle>
        </div>

        <div className="space-y-4 px-5 py-5">
          {blocking ? (
            <DialogDescription className="text-[13px]">
              This version of Narator is no longer supported. Update to keep using it.
            </DialogDescription>
          ) : (
            <>
              <DialogDescription className="sr-only">
                Narator downloads its local models once, the first time you sign in.
              </DialogDescription>
              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="truncate text-foreground">
                    {current ? (
                      <>
                        {failed ? 'Stopped at' : verb} <span className="font-medium">{current.name}</span>
                      </>
                    ) : (
                      'Finishing up'
                    )}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {percent}% · {formatMB(totalReceived)} / {formatMB(totalSize)}
                  </span>
                </div>
                <Progress value={percent} />
              </div>
              {failed && <p className="text-[12px] text-destructive">{current?.error ?? status.error ?? 'Something went wrong.'}</p>}
            </>
          )}

          {(blocking || failed) && (
            <div className="flex justify-end">
              {blocking ? (
                <Button onClick={() => void getTrpc().models.openWebUrl.mutate()}>Get the latest version</Button>
              ) : (
                <Button onClick={retry}>Retry</Button>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

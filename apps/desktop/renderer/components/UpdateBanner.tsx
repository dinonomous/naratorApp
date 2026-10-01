import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { getTrpc } from '@/lib/trpc'
import { useUpdateStatus } from '@/hooks/useUpdateStatus'

/**
 * A new version of the app. Windows downloads it in the background and asks for a restart;
 * unsigned macOS can't self-update, so it links the download page instead. "Update required"
 * (the API's version floor) is ModelDownloadDialog's job, not this card's.
 */
export function UpdateBanner() {
  const status = useUpdateStatus()
  // "Later" hides the card for that version only; a newer one shows it again.
  const [dismissed, setDismissed] = useState<string | null>(null)

  if (!status || !('version' in status) || dismissed === status.version) return null

  const install = async () => {
    const r = await getTrpc().updates.install.mutate()
    if (!r.ok && r.message) toast.info(r.message)
  }

  return (
    <div
      role="status"
      className="fixed bottom-4 right-4 z-50 w-80 space-y-3 rounded-xl border bg-card p-4 text-[13px] text-card-foreground shadow-lg"
    >
      {status.state === 'downloading' && (
        <>
          <p>Downloading Narator {status.version}…</p>
          <Progress value={status.percent} />
        </>
      )}
      {status.state === 'ready' && (
        <>
          <p>
            Narator {status.version} is ready. <span className="text-muted-foreground">Restart to finish updating.</span>
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setDismissed(status.version)}>
              Later
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void install()}>
              Restart to update
            </Button>
          </div>
        </>
      )}
      {status.state === 'manual' && (
        <>
          <p>
            Narator {status.version} is out.{' '}
            <span className="text-muted-foreground">Download it and replace this version in Applications.</span>
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setDismissed(status.version)}>
              Later
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void getTrpc().updates.openDownload.mutate()}>
              Download
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

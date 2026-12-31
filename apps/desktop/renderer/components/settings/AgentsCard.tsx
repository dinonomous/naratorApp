import { useState } from 'react'
import { Bot, Check, Loader2, Plug, PlugZap, Power, PowerOff, RefreshCw, TriangleAlert, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { LoadingState } from '@/components/ui/empty-state'
import { Segmented } from '@/components/ui/segmented'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Status = RouterOutputs['mcp']['status']
type Harness = keyof Status['harnesses']

const HARNESSES: { id: Harness; label: string }[] = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
]

const STATES = [
  { id: 'off', label: 'Off', icon: PowerOff },
  { id: 'on', label: 'On', icon: Power },
] as const

function ago(at: number): string {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  return `${Math.round(s / 3600)} h ago`
}

/**
 * Settings → Agents (docs/plans/desktop/23). The only UI the agent server has: the switch, and one Connect
 * row per harness. Runs a harness starts show up in the run strip like any other run.
 */
export function AgentsCard() {
  const { data, loading, refetch } = useQuery<Status | null>(() => getTrpc().mcp.status.query(), [], null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<Harness | null>(null)
  const [allowTools, setAllowTools] = useState(true)
  const [stopHook, setStopHook] = useState(true)

  const run = async (key: string, action: () => Promise<unknown>, success?: string) => {
    setBusy(key)
    try {
      await action()
      if (success) toast.success(success)
    } catch (err) {
      reportError('Agents', err)
    } finally {
      setBusy(null)
      void refetch()
    }
  }

  if (loading || !data) return <LoadingState shape="rows" count={2} />
  const label = (h: Harness) => HARNESSES.find((x) => x.id === h)!.label

  return (
    <Card>
      <CardContent className="divide-y">
        <div className="flex flex-wrap items-center gap-3 pb-3">
          <Bot className="size-4 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-primary">Allow agents to connect</div>
            <p className="text-xs text-muted-foreground">
              Lets Claude Code, Codex or OpenCode read your library and run chapters from their chat. Runs they start use their model, not
              your API keys.
            </p>
          </div>
          <Segmented
            label="Allow agents to connect"
            value={data.enabled ? 'on' : 'off'}
            options={STATES}
            disabled={busy !== null}
            onChange={(v) => run('toggle', () => getTrpc().mcp.setEnabled.mutate({ enabled: v === 'on' }))}
          />
        </div>

        {data.enabled && data.portMoved && (
          <p className="flex items-center gap-2 py-3 text-xs text-warning">
            <TriangleAlert className="size-3.5 shrink-0" />
            Port 47123 was taken, so the server is on {data.port} for now. Connect again so your agents find it.
          </p>
        )}

        {HARNESSES.map(({ id, label }) => {
          const h = data.harnesses[id]
          return (
            <div key={id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="w-28 shrink-0 font-medium text-primary">{label}</div>
              {!h.installed ? (
                <Badge variant="secondary">not installed</Badge>
              ) : h.connected ? (
                <Badge variant="success">
                  <Check className="size-3" /> connected{h.lastSeen ? ` · last call ${ago(h.lastSeen)}` : ''}
                </Badge>
              ) : (
                <Badge variant="secondary">not connected</Badge>
              )}
              {h.installed && h.connected && h.stopHook === 'needs-approval' && (
                <Badge variant="warning" title="Codex runs a hook only after you approve it">
                  <TriangleAlert className="size-3" /> approve the Stop hook: type /hooks in Codex
                </Badge>
              )}
              {h.installed && h.connected && h.stopHook === 'outdated' && (
                <Badge variant="warning" title="An older hook that no longer keeps the agent working. Reconnect to update it.">
                  <TriangleAlert className="size-3" /> Stop hook outdated: reconnect
                </Badge>
              )}
              {h.installed && h.connected && h.stopHook === 'off' && (
                <Badge variant="secondary" title="Without it the agent may stop mid-run. Reconnect to add it.">
                  Stop hook off
                </Badge>
              )}
              <div className="ml-auto flex items-center gap-2">
                {h.installed && h.connected && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => run(id, () => getTrpc().mcp.disconnect.mutate({ harness: id }), `${label} disconnected`)}
                  >
                    {busy === id ? <Loader2 className="size-4 animate-spin" /> : <Unplug className="size-4" />} Disconnect
                  </Button>
                )}
                {h.installed && (
                  <Button size="sm" variant="secondary" disabled={busy !== null || !data.running} onClick={() => setConfirming(id)}>
                    {h.connected ? <PlugZap className="size-4" /> : <Plug className="size-4" />} {h.connected ? 'Reconnect' : 'Connect'}
                  </Button>
                )}
              </div>
            </div>
          )
        })}

        <div className="flex flex-wrap items-center gap-3 pt-3">
          <p className="min-w-0 flex-1 text-xs text-muted-foreground">
            Connecting saves a private access token in that agent&apos;s own settings file, readable only by your user account. Renewing it
            disconnects every agent until you connect them again.
          </p>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => run('rotate', () => getTrpc().mcp.rotateToken.mutate(), 'Token renewed — connect your agents again')}
          >
            {busy === 'rotate' ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Renew token
          </Button>
        </div>
      </CardContent>

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        {confirming && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Connect {label(confirming)}?</AlertDialogTitle>
              <AlertDialogDescription>Narrator will run this for you:</AlertDialogDescription>
            </AlertDialogHeader>
            <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-fill p-3 font-mono text-[11px] text-foreground">
              {data.harnesses[confirming].command}
            </pre>
            {data.harnesses[confirming].stopHook !== null ? (
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <Checkbox checked={stopHook} onCheckedChange={(v) => setStopHook(v === true)} className="mt-0.5" />
                <span>
                  Keep working until the run is done. Adds a Stop hook to {label(confirming)}&apos;s settings, so it can&apos;t end its turn
                  while a run still needs it.
                  {confirming === 'codex'
                    ? ' Codex then asks you to approve it once: type /hooks in Codex.'
                    : ' It applies to new Claude Code sessions.'}
                </span>
              </label>
            ) : (
              <p className="text-xs text-muted-foreground">OpenCode has no Stop hook here, so keep its chat open until the run finishes.</p>
            )}
            {confirming === 'claude-code' && (
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <Checkbox checked={allowTools} onCheckedChange={(v) => setAllowTools(v === true)} className="mt-0.5" />
                <span>
                  Let Claude Code use Narrator&apos;s tools without asking each time. Otherwise it asks before every step, and a run waits
                  while a prompt goes unanswered.
                </span>
              </label>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const harness = confirming
                  void run(
                    harness,
                    () =>
                      getTrpc().mcp.connect.mutate({
                        harness,
                        allowTools: harness === 'claude-code' && allowTools,
                        stopHook: data.harnesses[harness].stopHook !== null && stopHook,
                      }),
                    `${label(harness)} connected`,
                  )
                }}
              >
                Connect
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </Card>
  )
}

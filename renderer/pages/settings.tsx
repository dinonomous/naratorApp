import { useEffect, useState } from 'react'
import Head from 'next/head'
import { Check, FolderOpen, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Stat } from '@/components/ui/stat'
import { PageBody, PageHeader, Section } from '@/components/layout/Page'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type SystemInfo = RouterOutputs['system']['info']
type OpenTarget = 'userData' | 'storageRoot' | 'logFile' | 'database'

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

/** Label + value row, with the value monospaced and selectable for copying out. */
function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-all text-right font-mono text-xs" data-selectable>
        {value}
      </span>
    </div>
  )
}

function KeyBadge({ set }: { set: boolean }) {
  return set ? (
    <Badge variant="success">
      <Check className="size-3" /> set
    </Badge>
  ) : (
    <Badge variant="secondary">
      <X className="size-3" /> not set
    </Badge>
  )
}

/**
 * Read-only diagnostics. Every knob shown here comes from `.env` and is read
 * once at startup (main/core/config.ts), so this reports effective values rather
 * than offering to edit them — an editable copy that needed a restart to take
 * effect would be worse than none. API keys report presence only; the values
 * never leave the main process.
 */
export default function SettingsPage() {
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    getTrpc()
      .system.info.query()
      .then(setInfo)
      .catch((err) => toast.error('Failed to load system info', { description: String(err) }))
      .finally(() => setLoading(false))
  }, [])

  const reveal = async (target: OpenTarget) => {
    try {
      await getTrpc().system.openPath.mutate({ target })
    } catch (err) {
      toast.error('Could not open that location', { description: String(err) })
    }
  }

  return (
    <>
      <Head>
        <title>Settings — naratorApp</title>
      </Head>

      <PageHeader
        title="Settings"
        description="Effective configuration and where this app keeps your data."
      />

      <PageBody>
        {loading || !info ? (
          <div className="flex justify-center py-12">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-8">
            <Section title="Storage">
              <div className="grid gap-3 sm:grid-cols-3">
                <Stat label="Stored assets" value={info.storage.assetCount} />
                <Stat label="On disk" value={formatBytes(info.storage.totalBytes)} />
                <Stat
                  label="Videos"
                  value={info.storage.byKind.video?.count ?? 0}
                  hint={formatBytes(info.storage.byKind.video?.bytes ?? 0)}
                />
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Locations</CardTitle>
                  <CardDescription>
                    Panel crops and panel audio are not stored — they are derived on demand from
                    the raw chapter image and the saved narration.
                  </CardDescription>
                </CardHeader>
                <CardContent className="divide-y">
                  <Row label="Storage root" value={info.paths.storageRoot} />
                  <Row label="Database" value={info.paths.database} />
                  <Row label="User data" value={info.paths.userData} />
                  <Row label="Log file" value={info.paths.logFile} />
                  <div className="flex flex-wrap gap-2 pt-3">
                    <Button variant="outline" size="sm" onClick={() => reveal('storageRoot')}>
                      <FolderOpen className="mr-2 size-4" /> Open storage
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => reveal('userData')}>
                      <FolderOpen className="mr-2 size-4" /> Open user data
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => reveal('logFile')}>
                      <FolderOpen className="mr-2 size-4" /> Reveal log file
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </Section>

            <Section
              title="Models"
              description="Set through environment variables in .env; a change needs an app restart."
            >
              <Card>
                <CardContent className="divide-y pt-6">
                  <Row label="Provider" value={info.llm.provider} />
                  <Row label="Narration model" value={info.llm.narrationModel} />
                  <Row label="Vision model" value={info.llm.visionModel} />
                  <Row label="Thinking level" value={info.llm.thinkingLevel} />
                  <Row label="GOOGLE_API_KEY" value={<KeyBadge set={info.llm.googleApiKeySet} />} />
                  <Row
                    label="OPENAI_API_KEY"
                    value={<KeyBadge set={info.llm.openaiApiKeySet} />}
                  />
                  <Row
                    label="OpenAI fallback"
                    value={info.llm.openaiFallbackEnabled ? 'enabled' : 'disabled'}
                  />
                  <Row
                    label="POLLINATIONS_API_KEY"
                    value={<KeyBadge set={info.llm.pollinationsApiKeySet} />}
                  />
                </CardContent>
              </Card>
            </Section>

            <Section title="Pipeline tuning">
              <Card>
                <CardContent className="divide-y pt-6">
                  <Row label="Vision batch size" value={info.pipeline.visionBatchSize} />
                  <Row label="Panel max px" value={info.pipeline.panelMaxPx} />
                  <Row label="Narration batch size" value={info.pipeline.narrationBatchSize} />
                  <Row label="Story memory window" value={info.pipeline.recentWindow} />
                  <Row label="TTS workers" value={info.pipeline.ttsWorkers} />
                  <Row
                    label="TTS voices"
                    value={`${info.pipeline.ttsVoiceBase} → ${info.pipeline.ttsVoiceTension}`}
                  />
                  <Row label="Video render workers" value={info.pipeline.videoWorkers} />
                  <Row label="YOLO confidence" value={info.pipeline.yoloConf} />
                </CardContent>
              </Card>
            </Section>

            <Section title="About">
              <Card>
                <CardContent className="divide-y pt-6">
                  <Row
                    label="Version"
                    value={`${info.app.version}${info.app.packaged ? '' : ' (dev)'}`}
                  />
                  <Row label="Electron" value={info.app.electron} />
                  <Row label="Chromium" value={info.app.chrome} />
                  <Row label="Node" value={info.app.node} />
                  <Row label="Platform" value={`${info.app.platform} · ${info.app.cpus} cores`} />
                </CardContent>
              </Card>
            </Section>
          </div>
        )}
      </PageBody>
    </>
  )
}

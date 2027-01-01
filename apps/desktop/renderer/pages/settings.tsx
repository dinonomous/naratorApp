import { useEffect, useState } from 'react'
import Head from 'next/head'
import { FolderOpen, Monitor, Moon, Sun, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Stat } from '@/components/ui/stat'
import { LoadingState } from '@/components/ui/empty-state'
import { PageBody, PageHeader, Section } from '@/components/layout/Page'
import { ModelsCard } from '@/components/settings/ModelsCard'
import { ProvidersCard } from '@/components/settings/ProvidersCard'
import { AccountCard } from '@/components/settings/AccountCard'
import { VoiceCard } from '@/components/voice/VoiceCard'
import { WatermarkCard } from '@/components/settings/WatermarkCard'
import { AgentsCard } from '@/components/settings/AgentsCard'
import { ConnectorsCard } from '@/components/connectors/ConnectorsCard'
import { PerformanceCard } from '@/components/settings/PerformanceCard'
import { LibraryUpdatesCard } from '@/components/settings/LibraryUpdatesCard'
import { Segmented } from '@/components/ui/segmented'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { formatBytes } from '@/lib/utils'
import { useTheme, type ThemePref } from '@/lib/theme'
import type { RouterOutputs } from '@/lib/trpcTypes'

type SystemInfo = RouterOutputs['system']['info']
type OpenTarget = 'userData' | 'storageRoot' | 'logFile' | 'database'

/** Label + value row, with the value monospaced and selectable for copying out. */
function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-all text-right font-mono text-[12px]" data-selectable>
        {value}
      </span>
    </div>
  )
}

const THEMES: Array<{ id: ThemePref; label: string; icon: typeof Sun }> = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
]

/** Light, dark, or whatever the OS is set to. Stored per machine, applied before first paint. */
function AppearanceControl() {
  const { pref, setPref } = useTheme()
  return <Segmented label="Theme" value={pref} options={THEMES} onChange={setPref} />
}

/**
 * Providers and Models are editable and stored in the DB (main/shared/settings);
 * they take effect from the next stage, so they need no restart. Everything
 * below them is read-only diagnostics: env-backed knobs read once at startup
 * (main/core/config.ts), where an editable copy that needed a restart would be
 * worse than none. API keys go in and never come back out — only their status.
 */
export default function SettingsPage() {
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [clearingCache, setClearingCache] = useState(false)
  const {
    data: settings,
    error: settingsError,
    refetch: refetchSettings,
  } = useQuery<RouterOutputs['settings']['get'] | null>(() => getTrpc().settings.get.query(), [], null)

  useEffect(() => {
    getTrpc()
      .system.info.query()
      .then(setInfo)
      .catch((err) => reportError('Failed to load system info', err))
      .finally(() => setLoading(false))
  }, [])

  const reveal = async (target: OpenTarget) => {
    try {
      await getTrpc().system.openPath.mutate({ target })
    } catch (err) {
      reportError('Could not open that location', err)
    }
  }

  const clearCache = async () => {
    setClearingCache(true)
    try {
      const result = await getTrpc().system.clearDerivedCache.mutate()
      setInfo(await getTrpc().system.info.query())
      toast.success('Derived cache cleared', { description: `${formatBytes(result.bytes)} can be regenerated when needed.` })
    } catch (err) {
      reportError('Could not clear derived cache', err)
    } finally {
      setClearingCache(false)
    }
  }

  return (
    <>
      <Head>
        <title>Settings — Narator</title>
      </Head>

      <PageHeader title="Settings" description="How the app looks, the API keys and model each stage runs, and where your data lives." />

      <PageBody>
        {loading || !info ? (
          <LoadingState shape="cards" count={3} />
        ) : (
          <div className="space-y-7">
            <Section title="Appearance" description="Follows your system unless you pick one.">
              <AppearanceControl />
            </Section>

            <Section title="Performance" description="How hard video rendering and panel and face detection push your computer.">
              <PerformanceCard />
            </Section>

            <Section
              title="Library updates"
              description="Checks followed series for new chapters, including while the window is closed if Narrator stays in the tray."
            >
              <LibraryUpdatesCard />
            </Section>

            <Section title="Account" description="Your Narator sign-in and the devices linked to it.">
              <AccountCard />
            </Section>

            {!settings && settingsError !== null && (
              <p className="text-destructive">
                Couldn&apos;t load settings: {settingsError instanceof Error ? settingsError.message : String(settingsError)}
              </p>
            )}
            {settings && (
              <>
                <Section title="Providers" description="API keys, stored in app.db — encrypted with the OS keychain where there is one.">
                  <ProvidersCard keys={settings.keys} onChange={refetchSettings} />
                </Section>
                <Section
                  title="Models"
                  description="Which provider and model each stage runs. A change applies from the next stage that starts — no restart."
                >
                  <ModelsCard settings={settings} onChange={refetchSettings} />
                </Section>
                <Section
                  title="Narrator voice"
                  description="The default voice for every series. A series can have its own, set from a chapter's TTS view."
                >
                  <VoiceCard />
                </Section>
                <Section title="Watermark" description="Burned into every chapter, recap and range video, from every series.">
                  <WatermarkCard />
                </Section>
                <Section
                  title="Agents"
                  description="Claude Code, Codex or OpenCode can run Narrator from their chat, using their own model."
                >
                  <AgentsCard />
                </Section>
                <Section
                  title="Connectors"
                  description="Connect your own social accounts with your own keys. Tokens stay on this computer; an agent can publish once connected."
                >
                  <ConnectorsCard />
                </Section>
              </>
            )}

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
                  <CardTitle>Derived cache</CardTitle>
                  <CardDescription>
                    {formatBytes(info.storage.derivedCache.bytes)} in {info.storage.derivedCache.count} regenerable files. Panel previews,
                    cleaned panels and thumbnails stay out of Assets because deleting them never removes source art, narration, or finished
                    videos. The app retains recently used files for up to {formatBytes(info.storage.derivedCacheMaxBytes)} and evicts idle
                    files after 30 days.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm text-muted-foreground">
                    Missing cache inputs are rebuilt automatically during preview or video rendering.
                  </span>
                  <Button variant="secondary" size="sm" disabled={clearingCache} onClick={clearCache}>
                    <Trash2 /> {clearingCache ? 'Clearing…' : 'Clear derived cache'}
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Locations</CardTitle>
                  <CardDescription>
                    Panel crops and panel audio are not stored — they are derived on demand from the raw chapter image and the saved
                    narration.
                  </CardDescription>
                </CardHeader>
                <CardContent className="divide-y">
                  <Row label="Storage root" value={info.paths.storageRoot} />
                  <Row label="Database" value={info.paths.database} />
                  <Row label="User data" value={info.paths.userData} />
                  <Row label="Log file" value={info.paths.logFile} />
                  <div className="flex flex-wrap gap-2 pt-3">
                    <Button variant="secondary" size="sm" onClick={() => reveal('storageRoot')}>
                      <FolderOpen /> Open storage
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => reveal('userData')}>
                      <FolderOpen /> Open user data
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => reveal('logFile')}>
                      <FolderOpen /> Reveal log file
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </Section>
          </div>
        )}
      </PageBody>
    </>
  )
}

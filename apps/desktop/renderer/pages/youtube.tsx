import { useCallback, useEffect, useRef, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { Loader2, MonitorPlay, Plus, RefreshCw } from 'lucide-react'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { LoadingState } from '@/components/ui/empty-state'
import { RemoteImage } from '@/components/ui/remote-image'
import { Segmented } from '@/components/ui/segmented'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PageBody, PageHeader } from '@/components/layout/Page'
import { ComposerDialog } from '@/components/publishing/ComposerDialog'
import { JobsList } from '@/components/publishing/JobsList'
import { PlaylistsTab } from '@/components/publishing/PlaylistsTab'
import { VideosTab } from '@/components/publishing/VideosTab'
import { getTrpc } from '@/lib/trpc'
import { parseSqliteTs } from '@/lib/utils'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Overview = RouterOutputs['publish']['overview']
type Job = RouterOutputs['publish']['jobs'][number]
type Source = RouterOutputs['publish']['sources'][number]
type Tab = 'uploads' | 'videos' | 'playlists'

function formatSyncTime(value: string | null | undefined): string {
  if (!value) return 'never'
  const ms = parseSqliteTs(value) ?? Date.parse(value)
  if (Number.isNaN(ms)) return 'never'
  const mins = Math.round((Date.now() - ms) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/**
 * The YouTube page (plan 38 follow-up): cached channel videos and playlists,
 * series <-> playlist links, the upload drafts/queue and progress. Visible
 * from the sidebar only while a YouTube connection is active.
 */
export default function YoutubePage() {
  const [overview, setOverview] = useState<Overview | null>(null)
  const [jobs, setJobs] = useState<Job[]>([])
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [tab, setTab] = useState<Tab>('uploads')
  const [sources, setSources] = useState<Source[]>([])
  const [composerOpen, setComposerOpen] = useState(false)
  const [editJob, setEditJob] = useState<Job | null>(null)
  const [initialSourceKey, setInitialSourceKey] = useState<string | null>(null)

  const autoSynced = useRef<Set<number>>(new Set())
  const prevJobs = useRef<Map<number, Job['status']>>(new Map())
  const eventsReady = useRef(false)
  const syncRef = useRef<(id: number) => Promise<unknown>>(async () => {})

  const setJobsAndTrack = useCallback((rows: Job[]) => {
    const map = new Map<number, Job['status']>()
    for (const job of rows) map.set(job.id, job.status)
    prevJobs.current = map
    setJobs(rows)
  }, [])

  const reloadOverview = useCallback(async (connectionId?: number) => {
    const data = await getTrpc().publish.overview.query(connectionId ? { connectionId } : undefined)
    setOverview(data)
    return data
  }, [])

  const sync = useCallback(
    async (connectionId: number) => {
      setSyncing(true)
      try {
        const { errors } = await getTrpc().publish.sync.mutate({ connectionId })
        const data = await reloadOverview(connectionId)
        if (errors.length > 0) reportError('YouTube sync', new Error(errors.join(' · ')))
        return data
      } catch (err) {
        reportError('YouTube sync failed', err)
      } finally {
        setSyncing(false)
      }
    },
    [reloadOverview],
  )
  syncRef.current = sync

  const reloadJobs = useCallback(async () => {
    try {
      setJobsAndTrack(await getTrpc().publish.jobs.query())
    } catch (err) {
      reportError('Load upload queue', err)
    }
  }, [setJobsAndTrack])

  useEffect(() => {
    let cancelled = false
    reloadOverview()
      .catch((err) => reportError('Load YouTube page', err))
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    void reloadJobs()

    const sub = getTrpc().publish.events.subscribe(undefined, {
      onData: (rows) => {
        if (cancelled) return
        // The first event is the initial snapshot; don't treat old finished uploads as new.
        if (!eventsReady.current) {
          eventsReady.current = true
          setJobsAndTrack(rows)
          return
        }
        const finished: number[] = []
        for (const job of rows) {
          const before = prevJobs.current.get(job.id)
          if (job.status === 'done' && before !== 'done') finished.push(job.connectionId)
        }
        setJobsAndTrack(rows)
        // A finished upload changed the channel's video list; refresh that connection's cache.
        for (const connectionId of new Set(finished)) void syncRef.current(connectionId)
      },
      onError: (err) => reportError('Lost upload live updates', err),
    })
    return () => {
      cancelled = true
      sub.unsubscribe()
    }
  }, [reloadJobs, reloadOverview, setJobsAndTrack])

  // First open of a connection: fetch from YouTube once if the cache is stale/missing.
  useEffect(() => {
    if (!overview?.connectionId || !overview.needsSync || syncing) return
    if (autoSynced.current.has(overview.connectionId)) return
    autoSynced.current.add(overview.connectionId)
    void sync(overview.connectionId)
  }, [overview, syncing, sync])

  const switchConnection = (id: number) => {
    setOverview(null)
    setLoading(true)
    autoSynced.current.delete(id)
    reloadOverview(id)
      .then((data) => {
        if (data?.connectionId) void reloadJobs()
      })
      .catch((err) => reportError('Load YouTube page', err))
      .finally(() => setLoading(false))
  }

  const openComposer = async (job: Job | null, sourceKey?: string) => {
    const connectionId = overview?.connectionId
    if (!connectionId) return
    try {
      const list = await getTrpc().publish.sources.query({ connectionId })
      setSources(list)
      setEditJob(job)
      setInitialSourceKey(sourceKey ?? null)
      setComposerOpen(true)
    } catch (err) {
      reportError('Load publishable videos', err)
    }
  }

  const selected = overview?.connections.find((c) => c.id === overview.connectionId) ?? overview?.connections[0]
  const hasActive = overview?.connections.some((c) => c.status === 'active') ?? false
  const syncErrors = [overview?.syncs?.videos.error, overview?.syncs?.playlists.error].filter(Boolean) as string[]
  const lastSync = overview?.syncs
    ? ([overview.syncs.videos.syncedAt, overview.syncs.playlists.syncedAt].filter(Boolean).sort().pop() ?? null)
    : null

  const activeJobs = jobs.filter((j) => j.status === 'uploading' || j.status === 'queued').length

  return (
    <>
      <Head>
        <title>YouTube — Narator</title>
      </Head>

      <PageHeader
        title="YouTube"
        description="Cached channel videos and playlists, series links, and your upload queue."
        actions={
          overview && hasActive ? (
            <>
              {overview.connections.length > 1 && selected && (
                <Select value={String(selected.id)} onValueChange={(v) => switchConnection(Number(v))}>
                  <SelectTrigger className="h-8 w-44 text-xs" aria-label="YouTube channel">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {overview.connections.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>
                        {c.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={syncing || overview.connectionId === null}
                onClick={() => overview.connectionId && void sync(overview.connectionId)}
              >
                {syncing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh
              </Button>
              <Button size="sm" disabled={overview.connectionId === null} onClick={() => void openComposer(null)}>
                <Plus className="size-4" /> New upload
              </Button>
            </>
          ) : undefined
        }
        tabs={
          overview && hasActive ? (
            <Segmented<Tab>
              label="YouTube sections"
              value={tab}
              onChange={setTab}
              options={[
                { id: 'uploads', label: activeJobs > 0 ? `Uploads (${activeJobs})` : 'Uploads' },
                { id: 'videos', label: `Videos (${overview.videos.length})` },
                { id: 'playlists', label: `Playlists (${overview.playlists.length})` },
              ]}
            />
          ) : undefined
        }
      />

      <PageBody width="wide">
        {loading ? (
          <LoadingState shape="cards" count={2} />
        ) : !overview ? (
          <p className="text-sm text-destructive">Couldn&apos;t load YouTube data.</p>
        ) : !hasActive ? (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <MonitorPlay className="size-4" /> {overview.connections.length > 0 ? 'Reconnect YouTube' : 'Connect YouTube first'}
              </CardTitle>
              <CardDescription>
                {overview.connections.length > 0
                  ? 'Your YouTube connection needs to be reconnected before videos and uploads can load.'
                  : 'The YouTube page appears once a channel is connected. Add your own Google OAuth client in Settings → Connectors.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button asChild size="sm">
                <Link href="/settings">Open Settings → Connectors</Link>
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {selected && selected.status !== 'active' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                <span>{selected.label} needs to be reconnected before uploading.</span>
                <Button asChild size="sm" variant="secondary">
                  <Link href="/settings">Reconnect in Settings</Link>
                </Button>
              </div>
            )}

            {selected && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3">
                {selected.avatarUrl ? (
                  <RemoteImage
                    src={selected.avatarUrl}
                    loading="eager"
                    className="size-10 shrink-0 rounded-full ring-2 ring-border"
                    fallback={
                      <span className="grid size-full place-items-center bg-fill text-muted-foreground">
                        <MonitorPlay className="size-4" />
                      </span>
                    }
                  />
                ) : (
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-fill text-muted-foreground">
                    <MonitorPlay className="size-4" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-[13px] font-semibold text-primary">{selected.label}</p>
                    <Badge variant="secondary">YouTube</Badge>
                    {selected.status !== 'active' && <Badge variant="warning">needs reconnect</Badge>}
                  </div>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="font-mono text-[11px]">{selected.remoteId}</span>
                    <span aria-hidden>·</span>
                    <span>synced {formatSyncTime(lastSync)}</span>
                    {syncing && (
                      <span className="inline-flex items-center gap-1 text-brand">
                        <Loader2 className="size-3 animate-spin" /> syncing…
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">{overview.videos.length} videos</Badge>
                  <Badge variant="secondary">{overview.playlists.length} playlists</Badge>
                  <Badge variant="secondary">{jobs.filter((j) => j.status === 'done').length} uploaded</Badge>
                </div>
              </div>
            )}

            {syncErrors.length > 0 && (
              <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive" role="alert">
                YouTube sync: {syncErrors.join(' · ')}
              </p>
            )}

            {tab === 'uploads' && (
              <JobsList
                jobs={jobs}
                onEdit={(job) => void openComposer(job)}
                onChanged={reloadJobs}
                onNewUpload={() => void openComposer(null)}
              />
            )}
            {tab === 'videos' && overview.connectionId !== null && (
              <VideosTab
                connectionId={overview.connectionId}
                videos={overview.videos}
                refresh={(force) =>
                  force && overview.connectionId
                    ? sync(overview.connectionId).then(() => {})
                    : reloadOverview(overview.connectionId ?? undefined).then(() => {})
                }
              />
            )}
            {tab === 'playlists' && overview.connectionId !== null && (
              <PlaylistsTab
                connectionId={overview.connectionId}
                playlists={overview.playlists}
                links={overview.links}
                series={overview.series}
                onChanged={() => reloadOverview(overview.connectionId ?? undefined).then(() => {})}
              />
            )}
          </div>
        )}
      </PageBody>

      {overview?.connectionId !== null && overview?.connectionId !== undefined && (
        <ComposerDialog
          open={composerOpen}
          onOpenChange={setComposerOpen}
          connectionId={overview.connectionId}
          sources={sources}
          playlists={overview.playlists}
          job={editJob}
          initialSourceKey={initialSourceKey}
          onSaved={async () => {
            await reloadJobs()
          }}
        />
      )}
    </>
  )
}

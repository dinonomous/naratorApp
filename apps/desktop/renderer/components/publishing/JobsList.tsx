import {
  BookOpen,
  Captions,
  ExternalLink,
  Film,
  History,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Progress } from '@/components/ui/progress'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Job = RouterOutputs['publish']['jobs'][number]

function statusBadge(status: Job['status']) {
  if (status === 'done') return <Badge variant="success">done</Badge>
  if (status === 'uploading') return <Badge variant="brand">uploading</Badge>
  if (status === 'queued') return <Badge variant="info">queued</Badge>
  if (status === 'failed') return <Badge variant="destructive">failed</Badge>
  return <Badge variant="secondary">draft</Badge>
}

function KindIcon({ kind, active }: { kind: Job['sourceKind']; active: boolean }) {
  const Icon = kind === 'chapter' ? BookOpen : kind === 'range' ? Film : kind === 'recap' ? History : Smartphone
  return (
    <span
      aria-hidden="true"
      className={`grid size-9 shrink-0 place-items-center rounded-lg ${active ? 'bg-brand/12 text-brand' : 'bg-fill text-muted-foreground'}`}
    >
      <Icon className="size-4" />
    </span>
  )
}

function JobCard({ job, onEdit, onChanged }: { job: Job; onEdit: (job: Job) => void; onChanged: () => Promise<void> }) {
  const run = async (action: () => Promise<unknown>, success?: string) => {
    try {
      await action()
      if (success) toast.success(success)
      await onChanged()
    } catch (err) {
      reportError('Upload action failed', err)
    }
  }

  const totalPlaylists = job.playlistIds.length
  const donePlaylists = job.playlistIds.filter((id) => job.steps.playlists?.[id] === 'done').length
  const uploading = job.status === 'uploading'

  return (
    <div className={`rounded-xl border bg-card p-4 ${uploading ? 'border-brand/35' : ''}`}>
      <div className="flex items-start gap-3">
        <KindIcon kind={job.sourceKind} active={uploading || job.status === 'queued'} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 truncate text-[13px] font-semibold text-primary">{job.title || 'Untitled upload'}</p>
            {statusBadge(job.status)}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {job.seriesTitle} · {job.sourceLabel}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{job.visibility}</Badge>
            {job.madeForKids && <Badge variant="secondary">made for kids</Badge>}
            {job.scheduledAt && <Badge variant="secondary">scheduled</Badge>}
            {job.steps.upload === 'done' && (
              <Badge variant="success">
                <Upload className="size-3" /> uploaded
              </Badge>
            )}
            {job.uploadCaptions && (
              <Badge variant={job.steps.captions === 'done' ? 'success' : job.steps.captions === 'failed' ? 'destructive' : 'secondary'}>
                <Captions className="size-3" /> captions {job.steps.captions ?? 'pending'}
              </Badge>
            )}
            {totalPlaylists > 0 && (
              <Badge variant={donePlaylists === totalPlaylists ? 'success' : 'secondary'}>
                playlists {donePlaylists}/{totalPlaylists}
              </Badge>
            )}
          </div>

          {uploading && (
            <div className="mt-3 space-y-1.5">
              <Progress value={job.progress} aria-label={`Uploading ${job.title}`} />
              <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground" role="status">
                <Loader2 className="size-3 animate-spin" /> Uploading… {job.progress}%
              </p>
            </div>
          )}

          {job.error && (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-destructive/8 px-2.5 py-2 text-xs text-destructive" role="alert">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{job.error}</span>
            </p>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-1.5 border-t pt-3">
        {job.error && job.remoteId && (
          <span className="mr-auto text-[11px] text-muted-foreground">Already uploaded — retry finishes the playlist steps.</span>
        )}
        {(job.status === 'draft' || job.status === 'failed') && (
          <Button size="sm" variant="secondary" onClick={() => onEdit(job)}>
            <Pencil className="size-3.5" /> Edit
          </Button>
        )}
        {job.status === 'draft' && (
          <Button size="sm" onClick={() => void run(() => getTrpc().publish.enqueueJob.mutate({ id: job.id }), 'Upload queued')}>
            <Play className="size-3.5" /> Queue
          </Button>
        )}
        {job.status === 'failed' && (
          <Button size="sm" onClick={() => void run(() => getTrpc().publish.enqueueJob.mutate({ id: job.id }), 'Retrying upload')}>
            <RefreshCw className="size-3.5" /> Retry
          </Button>
        )}
        {(job.status === 'uploading' || job.status === 'queued') && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void run(() => getTrpc().publish.cancelJob.mutate({ id: job.id }), 'Cancelling upload')}
          >
            <X className="size-3.5" /> Cancel
          </Button>
        )}
        {job.remoteId && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void getTrpc()
                .publish.openVideo.mutate({ remoteId: job.remoteId! })
                .catch((err) => reportError('Open YouTube video', err))
            }
          >
            <ExternalLink className="size-3.5" /> Open
          </Button>
        )}
        {!uploading && job.status !== 'queued' && (
          <Button size="sm" variant="ghost" onClick={() => void run(() => getTrpc().publish.deleteJob.mutate({ id: job.id }), 'Removed')}>
            <Trash2 className="size-3.5" /> Remove
          </Button>
        )}
      </div>
    </div>
  )
}

function Section({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  if (count === 0) return null
  return (
    <section>
      <h2 className="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
        {title} <span className="rounded-full bg-fill px-1.5 text-[10px] font-medium text-muted-foreground">{count}</span>
      </h2>
      <div className="space-y-2">{children}</div>
    </section>
  )
}

/** Upload queue + drafts + failures + history, grouped. Live updates come from the page's jobs subscription. */
export function JobsList({
  jobs,
  onEdit,
  onChanged,
  onNewUpload,
}: {
  jobs: Job[]
  onEdit: (job: Job) => void
  onChanged: () => Promise<void>
  onNewUpload: () => void
}) {
  if (jobs.length === 0) {
    return (
      <EmptyState
        icon={Upload}
        title="Nothing in the upload queue"
        description="Pick a rendered chapter, range, recap or short, fill in its title and description, and the app uploads it to YouTube here — or let an agent draft one over MCP."
        action={
          <Button size="sm" onClick={onNewUpload}>
            <Plus className="size-4" /> New upload
          </Button>
        }
      />
    )
  }

  const active = jobs.filter((j) => j.status === 'uploading' || j.status === 'queued')
  const drafts = jobs.filter((j) => j.status === 'draft')
  const failed = jobs.filter((j) => j.status === 'failed')
  const done = jobs.filter((j) => j.status === 'done')

  return (
    <div className="space-y-6">
      <Section title="In progress" count={active.length}>
        {active.map((job) => (
          <JobCard key={job.id} job={job} onEdit={onEdit} onChanged={onChanged} />
        ))}
      </Section>
      <Section title="Needs attention" count={failed.length}>
        {failed.map((job) => (
          <JobCard key={job.id} job={job} onEdit={onEdit} onChanged={onChanged} />
        ))}
      </Section>
      <Section title="Drafts" count={drafts.length}>
        {drafts.map((job) => (
          <JobCard key={job.id} job={job} onEdit={onEdit} onChanged={onChanged} />
        ))}
      </Section>
      <Section title="Completed" count={done.length}>
        {done.map((job) => (
          <JobCard key={job.id} job={job} onEdit={onEdit} onChanged={onChanged} />
        ))}
      </Section>
    </div>
  )
}

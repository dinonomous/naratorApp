import { useCallback, useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { BarChart3, Loader2, RefreshCw, X } from 'lucide-react'
import { reportError } from '@/lib/report'
import { useSeriesList } from '@/hooks/useSeries'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { EmptyState, LoadingState } from '@/components/ui/empty-state'
import { Pager } from '@/components/ui/pager'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ProgressBar, Stat } from '@/components/ui/stat'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { PageBody, PageHeader, Section } from '@/components/layout/Page'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { cn, parseSqliteTs } from '@/lib/utils'

type Summary = RouterOutputs['usage']['summary']
type Calls = RouterOutputs['usage']['calls']
type Allowance = RouterOutputs['usage']['opencodeAllowance']
type ChapterKey = { seriesSlug: string | null; chapterNumber: number | null }

const RANGES = [
  { value: '1', label: 'Last 24 hours' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
]
const CALLS_PAGE = 25
const GROUP_PAGE = 8

const fmt = (n: number) => n.toLocaleString()
const compact = (n: number) => Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n)
const cost = (usd: number | null) => (usd == null ? '—' : `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`)

function when(createdAt: string): string {
  const ms = parseSqliteTs(createdAt)
  return ms === null ? '—' : new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const whenIso = (iso: string) => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms)
    ? iso
    : new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function chapterLabel(key: ChapterKey, titles: Map<string, string>): string {
  if (key.seriesSlug === null) return 'Unattributed'
  const series = titles.get(key.seriesSlug) || key.seriesSlug
  return key.chapterNumber === null ? `${series} · series-level` : `${series} · Chapter ${key.chapterNumber}`
}

interface GroupRow {
  key: string
  name: React.ReactNode
  calls: number
  failed: number
  totalTokens: number
  costUsd: number | null
  onClick?: () => void
  active?: boolean
}

/** One breakdown: name, share of all tokens, calls, cost. Paged so a long chapter list stays compact. */
function Breakdown({ rows, grandTotal }: { rows: GroupRow[]; grandTotal: number }) {
  const [page, setPage] = useState(0)
  useEffect(() => setPage(0), [rows.length])
  if (rows.length === 0) return <p className="text-[12px] text-muted-foreground">No calls in this range.</p>
  return (
    <>
      <div className="overflow-hidden rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Name</TableHead>
              <TableHead className="w-40">Tokens</TableHead>
              <TableHead className="w-16 text-right">Calls</TableHead>
              <TableHead className="w-20 text-right">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.slice(page * GROUP_PAGE, (page + 1) * GROUP_PAGE).map((r) => (
              <TableRow key={r.key} onClick={r.onClick} className={cn(r.onClick && 'cursor-pointer', r.active && 'bg-fill')}>
                <TableCell className="max-w-0">
                  <div className="truncate">{r.name}</div>
                </TableCell>
                <TableCell>
                  <div className="tabular-nums">{fmt(r.totalTokens)}</div>
                  <ProgressBar value={r.totalTokens} total={grandTotal} className="mt-1" />
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.calls}
                  {r.failed > 0 && <span className="text-destructive"> ({r.failed}✕)</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">{cost(r.costUsd)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pager page={page} pageSize={GROUP_PAGE} total={rows.length} onPageChange={setPage} />
    </>
  )
}

/**
 * Model-call analytics from the `llm_calls` ledger: what was spent, on which
 * model, for which task and chapter. Activity answers "what ran"; this answers
 * "what it cost".
 */
export default function UsagePage() {
  const [range, setRange] = useState('7')
  const [chapter, setChapter] = useState<ChapterKey | null>(null)
  const [page, setPage] = useState(0)
  const [summary, setSummary] = useState<Summary | null>(null)
  const [calls, setCalls] = useState<Calls | null>(null)
  const [allowance, setAllowance] = useState<Allowance>(null)
  const [loading, setLoading] = useState(true)
  const { series } = useSeriesList()
  const titles = new Map(series.map((s) => [s.slug, s.title]))
  const days = range === 'all' ? undefined : Number(range)

  const load = useCallback(async () => {
    setLoading(true)
    // The allowance meter is optional and slow when the provider is unreachable: never hold the table behind it.
    const allowanceRequest = getTrpc()
      .usage.opencodeAllowance.query()
      .then(setAllowance)
      .catch((err) => reportError('OpenCode Go allowance unavailable', err, { toast: false }))
    try {
      const [s, c] = await Promise.all([
        getTrpc().usage.summary.query({ days }),
        getTrpc().usage.calls.query({
          days,
          chapter: chapter ?? undefined,
          limit: CALLS_PAGE,
          offset: page * CALLS_PAGE,
        }),
      ])
      setSummary(s)
      setCalls(c)
    } catch (err) {
      reportError('Failed to load usage', err)
    } finally {
      setLoading(false)
    }
    void allowanceRequest
  }, [days, chapter, page])

  useEffect(() => {
    load()
  }, [load])

  const totals = summary?.totals
  const grand = totals?.totalTokens ?? 0
  const sameChapter = (k: ChapterKey) =>
    chapter !== null && chapter.seriesSlug === k.seriesSlug && chapter.chapterNumber === k.chapterNumber

  return (
    <>
      <Head>
        <title>Usage — Narator</title>
      </Head>

      <PageHeader
        title="Usage"
        description="Every model call: tokens, cost, and which chapter spent them."
        actions={
          <>
            <Select
              value={range}
              onValueChange={(v) => {
                setRange(v)
                setPage(0)
              }}
            >
              <SelectTrigger size="sm" className="w-36" aria-label="Time range">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RANGES.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="secondary" size="sm" onClick={load} disabled={loading}>
              {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              Refresh
            </Button>
          </>
        }
      />

      <PageBody width="wide">
        {allowance && (
          <div className={summary ? 'mb-6' : ''}>
            <Section title="OpenCode Go allowance" description="Share of your Go plan limits used.">
              <div className="grid gap-3 sm:grid-cols-3">
                {(
                  [
                    ['5-hour limit', allowance.rolling],
                    ['Weekly limit', allowance.weekly],
                    ['Monthly limit', allowance.monthly],
                  ] as const
                ).map(([label, m]) => (
                  <Stat
                    key={label}
                    label={label}
                    value={`${m.percent}%`}
                    hint={
                      <>
                        <ProgressBar value={m.percent} total={100} />
                        <div className="mt-1">
                          {m.status === 'rate-limited' ? 'Limit reached' : 'Resets'} {whenIso(m.resetsAt)}
                        </div>
                      </>
                    }
                  />
                ))}
              </div>
            </Section>
          </div>
        )}
        {!summary ? (
          <LoadingState shape="wide" />
        ) : totals!.calls === 0 ? (
          <EmptyState
            icon={BarChart3}
            title="No model calls in this range"
            description="Calls are recorded as soon as a stage, thumbnail or outro talks to a model."
          />
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <Stat label="Total tokens" value={compact(grand)} hint={`${fmt(grand)} tokens`} />
              <Stat label="Input" value={compact(totals!.inputTokens)} hint={`${compact(totals!.cachedTokens)} cached`} />
              <Stat label="Output" value={compact(totals!.outputTokens)} />
              <Stat
                label="Calls"
                value={fmt(totals!.calls)}
                hint={totals!.failed > 0 ? <span className="text-destructive">{totals!.failed} failed</span> : 'none failed'}
              />
              <Stat
                label="Reported spend"
                value={cost(totals!.costUsd)}
                hint="OpenRouter billed + OpenCode Go allowance; others unpriced"
              />
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Section title="By model">
                <Breakdown
                  grandTotal={grand}
                  rows={summary.byModel.map((r) => ({
                    ...r,
                    key: `${r.provider}/${r.model}`,
                    name: (
                      <>
                        {r.model} <span className="text-[12px] text-muted-foreground">{r.provider}</span>
                      </>
                    ),
                  }))}
                />
              </Section>
              <Section title="By task">
                <Breakdown grandTotal={grand} rows={summary.byTask.map((r) => ({ ...r, key: r.label, name: r.label }))} />
              </Section>
            </div>

            <Section title="By chapter" description="Click a row to list only its calls below.">
              <Breakdown
                grandTotal={grand}
                rows={summary.byChapter.map((r) => ({
                  ...r,
                  key: `${r.seriesSlug}:${r.chapterNumber}`,
                  name: chapterLabel(r, titles),
                  active: sameChapter(r),
                  onClick: () => {
                    setChapter(sameChapter(r) ? null : { seriesSlug: r.seriesSlug, chapterNumber: r.chapterNumber })
                    setPage(0)
                  },
                }))}
              />
            </Section>

            <Section
              title="Calls"
              description={chapter ? chapterLabel(chapter, titles) : 'Newest first.'}
              actions={
                chapter && (
                  <Button variant="ghost" size="sm" onClick={() => setChapter(null)}>
                    <X />
                    Clear filter
                  </Button>
                )
              }
            >
              <div className="overflow-hidden rounded-xl border">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="w-32">When</TableHead>
                      <TableHead className="w-36">Task</TableHead>
                      <TableHead>Model</TableHead>
                      <TableHead>Chapter</TableHead>
                      <TableHead className="w-24 text-right">In</TableHead>
                      <TableHead className="w-20 text-right">Out</TableHead>
                      <TableHead className="w-20 text-right">Cost</TableHead>
                      <TableHead className="w-20 text-right">Time</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {calls?.rows.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className="text-[12px] text-muted-foreground">{when(c.createdAt)}</TableCell>
                        <TableCell>
                          {c.label}
                          {!c.ok && (
                            <Badge variant="destructive" className="ml-1.5" title={c.error ?? undefined}>
                              failed
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="max-w-0">
                          <div className="truncate" title={c.model}>
                            {c.model}
                          </div>
                          {c.servedBy && <div className="truncate text-[12px] text-muted-foreground">via {c.servedBy}</div>}
                        </TableCell>
                        <TableCell className="max-w-0 text-muted-foreground">
                          <div className="truncate">
                            {c.seriesSlug && c.chapterNumber !== null ? (
                              <Link
                                href={`/library/chapter?slug=${encodeURIComponent(c.seriesSlug)}&chapter=${c.chapterNumber}`}
                                className="hover:text-foreground hover:underline"
                              >
                                {chapterLabel(c, titles)}
                              </Link>
                            ) : (
                              chapterLabel(c, titles)
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {fmt(c.inputTokens)}
                          {c.cachedTokens > 0 && <div className="text-[12px] text-muted-foreground">{fmt(c.cachedTokens)} cached</div>}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(c.outputTokens)}</TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">{cost(c.costUsd)}</TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">{(c.latencyMs / 1000).toFixed(1)}s</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <Pager page={page} pageSize={CALLS_PAGE} total={calls?.total ?? 0} onPageChange={setPage} />
            </Section>
          </div>
        )}
      </PageBody>
    </>
  )
}

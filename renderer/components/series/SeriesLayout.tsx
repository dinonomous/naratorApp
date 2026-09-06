import Head from 'next/head'
import { Loader2 } from 'lucide-react'
import { PageHeader, PageTabs } from '@/components/layout/Page'
import { EmptyState } from '@/components/ui/empty-state'
import { useQueryParam } from '@/hooks/useQueryParam'
import { useSeries } from '@/hooks/useSeries'
import type { RouterOutputs } from '@/lib/trpcTypes'

type Series = RouterOutputs['series']['get']

export type SeriesContext = {
  slug: string
  series: Series
  refetchSeries: () => Promise<void>
}

const TABS = [
  { key: 'overview', path: '/library/series', label: 'Overview' },
  { key: 'chapters', path: '/library/series/chapters', label: 'Chapters' },
  { key: 'characters', path: '/library/series/characters', label: 'Characters' },
  { key: 'narration', path: '/library/series/narration', label: 'Narration' },
  { key: 'renders', path: '/library/series/renders', label: 'Renders' },
  { key: 'settings', path: '/library/series/settings', label: 'Settings' },
] as const

/**
 * Chrome shared by every `/library/series/*` route: reads `?slug=`, loads the
 * series once, and renders the header + tab row. Children get the loaded
 * series through a render prop, so each tab page is only its own content and
 * its own state — the previous single page held all five tabs' state at once.
 */
export function SeriesLayout({
  description,
  actions,
  children,
}: {
  description?: React.ReactNode
  actions?: React.ReactNode
  children: (ctx: SeriesContext) => React.ReactNode
}) {
  const slug = useQueryParam('slug')
  const { series, loading, refetch } = useSeries(slug)

  if (!slug || (loading && !series)) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (!series) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          title="Series not found"
          description={`No series is stored under “${slug}”.`}
        />
      </div>
    )
  }

  const title = series.title || slug

  return (
    <>
      <Head>
        <title>{`${title} — naratorApp`}</title>
      </Head>

      <PageHeader
        breadcrumbs={[{ label: 'Library', href: '/home' }, { label: title }]}
        title={
          <span className="flex items-center gap-2.5">
            {series.thumbnailUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={series.thumbnailUrl}
                alt=""
                className="size-7 shrink-0 rounded border object-cover"
              />
            ) : null}
            <span className="truncate">{title}</span>
            <span className="shrink-0 font-mono text-xs font-normal text-muted-foreground">
              {slug}
            </span>
          </span>
        }
        description={description}
        actions={actions}
        tabs={
          <PageTabs
            items={TABS.map((tab) => ({
              href: `${tab.path}?slug=${encodeURIComponent(slug)}`,
              label: tab.label,
            }))}
          />
        }
      />

      {children({ slug, series, refetchSeries: refetch })}
    </>
  )
}

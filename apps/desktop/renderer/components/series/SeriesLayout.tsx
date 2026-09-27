import Head from 'next/head'
import { PageHeader, PageTabs } from '@/components/layout/Page'
import { EmptyState, LoadingState, Skeleton } from '@/components/ui/empty-state'
import { useQueryParam } from '@/hooks/useQueryParam'
import { useSeries } from '@/hooks/useSeries'
import { useSourceCover } from '@/hooks/useSourceCover'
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
  { key: 'cast', path: '/library/series/cast', label: 'Cast' },
  { key: 'narration', path: '/library/series/narration', label: 'Narration' },
  { key: 'videos', path: '/library/series/videos', label: 'Videos' },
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
  backdrop = false,
  children,
}: {
  description?: React.ReactNode
  actions?: React.ReactNode
  /** Paint the series' cover behind the page, fading into the background. */
  backdrop?: boolean
  children: (ctx: SeriesContext) => React.ReactNode
}) {
  const slug = useQueryParam('slug')
  const { series, loading, refetch } = useSeries(slug)
  const cover = useSourceCover(backdrop ? series : null)

  if (!slug || (loading && !series)) {
    return (
      <>
        <div className="space-y-3 border-b px-5 py-4">
          <Skeleton className="h-3 w-32" />
          <Skeleton className="h-6 w-72" />
          <Skeleton className="h-7 w-96" />
        </div>
        <div className="mx-auto w-full max-w-5xl p-5">
          <LoadingState shape="cards" />
        </div>
      </>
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

  const page = (
    <>
      <Head>
        <title>{`${title} — Narator`}</title>
      </Head>

      <PageHeader
        breadcrumbs={[{ label: 'Library', href: '/home' }, { label: title }]}
        title={title}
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

  if (!backdrop) return page

  // The cover sits behind header and body and stays put while the body
  // scrolls over it; the gradient hands it off to the page colour.
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {cover && (
        // Anchored right at close to its own size (covers are small, and a
        // full-width stretch blurs them), dissolving left into the title side
        // and down into the page — a mask, so there is no edge to see.
        <img
          aria-hidden="true"
          src={cover}
          alt=""
          className="pointer-events-none absolute right-0 top-0 h-[30rem] w-[min(60%,46rem)] object-cover object-top opacity-90"
          style={{
            maskImage: 'linear-gradient(to right, transparent, black 55%), linear-gradient(to bottom, black 35%, transparent)',
            maskComposite: 'intersect',
          }}
        />
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">{page}</div>
    </div>
  )
}

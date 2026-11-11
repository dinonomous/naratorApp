import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout, type SeriesContext } from '@/components/series/SeriesLayout'
import { ShortsSection } from '@/components/series/shorts/ShortsSection'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'

/** Vertical recaps for Shorts, Reels and TikTok (plan 32). */
export default function SeriesShortsPage() {
  return <SeriesLayout>{(ctx) => <Shorts {...ctx} />}</SeriesLayout>
}

function Shorts({ slug, series }: SeriesContext) {
  const { data: shorts, loading, refetch } = useQuery(() => getTrpc().shorts.list.query({ slug }), [slug], [])

  return (
    <PageBody width="wide">
      <Section
        title={`Shorts · ${shorts.length}`}
        description="Vertical reels for Shorts, Reels and TikTok. Each exports with music and voice-only."
      >
        <ShortsSection slug={slug} seriesTitle={series.title} shorts={shorts} loading={loading} onChanged={refetch} />
      </Section>
    </PageBody>
  )
}

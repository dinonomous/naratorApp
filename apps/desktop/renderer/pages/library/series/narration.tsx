import { PageBody } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { SeriesSettingsCard } from '@/components/series/SeriesSettingsCard'
import { StoryMemoryCard } from '@/components/series/StoryMemoryCard'

/**
 * Everything that shapes how this series is told: the narrator's voice, and
 * what it remembers between chapters — the two things tuned between runs when
 * the output isn't landing.
 */
export default function SeriesNarrationPage() {
  return (
    <SeriesLayout>
      {({ slug, series, refetchSeries }) => (
        <PageBody>
          <div className="space-y-4">
            <SeriesSettingsCard slug={slug} series={series} onSaved={refetchSeries} />
            <StoryMemoryCard slug={slug} />
          </div>
        </PageBody>
      )}
    </SeriesLayout>
  )
}

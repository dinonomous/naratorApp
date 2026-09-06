import { PageBody } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { StoryMemoryCard } from '@/components/series/StoryMemoryCard'

/**
 * Everything that shapes the narrator's voice and what it remembers — the two
 * things you tune between runs when the output isn't landing.
 */
export default function SeriesNarrationPage() {
  return (
    <SeriesLayout description="Voice, tone, and the memory carried between chapters.">
      {({ slug }) => (
        <PageBody>
          <div className="space-y-6">
            <StoryMemoryCard slug={slug} />
          </div>
        </PageBody>
      )}
    </SeriesLayout>
  )
}

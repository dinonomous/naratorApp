import { PageBody } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { CharactersSection } from '@/components/series/CharactersSection'
import { RegistryHealthCard } from '@/components/series/RegistryHealthCard'
import { useCharacters } from '@/hooks/useCharacters'

/** The series' cast: who vision and narration can attribute a panel to. */
export default function SeriesCastPage() {
  return <SeriesLayout>{({ slug }) => <Cast slug={slug} />}</SeriesLayout>
}

function Cast({ slug }: { slug: string }) {
  const { characters, loading, refetch } = useCharacters(slug)

  return (
    <PageBody width="wide">
      <div className="space-y-4">
        <RegistryHealthCard seriesSlug={slug} onChanged={refetch} />
        <CharactersSection seriesSlug={slug} characters={characters} loading={loading} onChanged={refetch} />
      </div>
    </PageBody>
  )
}

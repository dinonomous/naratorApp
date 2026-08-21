import { PageBody } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { CharactersSection } from '@/components/series/CharactersSection'
import { useCharacters } from '@/hooks/useCharacters'

export default function SeriesCharactersPage() {
  return (
    <SeriesLayout description="Named characters vision can attribute panels to.">
      {({ slug }) => <Characters slug={slug} />}
    </SeriesLayout>
  )
}

function Characters({ slug }: { slug: string }) {
  const { characters, loading, refetch } = useCharacters(slug)

  return (
    <PageBody width="wide">
      <CharactersSection
        seriesSlug={slug}
        characters={characters}
        loading={loading}
        onChanged={refetch}
      />
    </PageBody>
  )
}

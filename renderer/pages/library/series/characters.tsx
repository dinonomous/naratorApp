import { PageBody, Section } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { CharactersSection } from '@/components/series/CharactersSection'
import { RegistryHealthCard } from '@/components/series/RegistryHealthCard'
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
      <div className="space-y-8">
        <Section
          title="Registry health"
          description="What the face matcher can actually use, and what is polluting it."
        >
          <RegistryHealthCard seriesSlug={slug} onChanged={refetch} />
        </Section>

        <Section title="Cast">
          <CharactersSection
            seriesSlug={slug}
            characters={characters}
            loading={loading}
            onChanged={refetch}
          />
        </Section>
      </div>
    </PageBody>
  )
}

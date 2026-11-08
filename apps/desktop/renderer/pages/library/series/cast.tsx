import { PageBody } from '@/components/layout/Page'
import { SeriesLayout } from '@/components/series/SeriesLayout'
import { CharactersSection } from '@/components/series/cast/CharactersSection'
import { FaceModelNotice } from '@/components/series/cast/FaceModelNotice'
import { RegistryHealthCard } from '@/components/series/cast/RegistryHealthCard'
import { useCharacters } from '@/hooks/useCharacters'
import { useRunRefresh } from '@/hooks/useRunRefresh'

/** The series' cast: who vision and narration can attribute a panel to. */
export default function SeriesCastPage() {
  return <SeriesLayout>{({ slug }) => <Cast slug={slug} />}</SeriesLayout>
}

function Cast({ slug }: { slug: string }) {
  const { characters, loading, refetch } = useCharacters(slug)
  // castId clusters faces and castResolve names them, both from a run.
  useRunRefresh(slug, refetch)

  return (
    <PageBody width="wide">
      <div className="space-y-4">
        <FaceModelNotice seriesSlug={slug} />
        <RegistryHealthCard seriesSlug={slug} onChanged={refetch} />
        <CharactersSection seriesSlug={slug} characters={characters} loading={loading} onChanged={refetch} />
      </div>
    </PageBody>
  )
}

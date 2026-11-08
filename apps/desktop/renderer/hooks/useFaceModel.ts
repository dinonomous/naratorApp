import { useEffect } from 'react'
import { toast } from 'sonner'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export type FaceModelStatus = RouterOutputs['characters']['faceModel']

// Series whose references this session already moved to the current face model: one refresh, one toast.
const refreshed = new Set<string>()

/**
 * The series' face vectors against the current face model. When the model changed, the cast REFERENCES are
 * re-encoded here (seconds), once, with one toast; chapters keep their faces and names and are listed in
 * `oldChapters` until their Cast ID is re-run. `reloadKey` re-reads after a run.
 */
export function useFaceModel(seriesSlug: string | undefined, reloadKey?: unknown) {
  const { data: status, refetch } = useQuery<FaceModelStatus | null>(
    seriesSlug ? () => getTrpc().characters.faceModel.query(seriesSlug) : null,
    [seriesSlug, reloadKey],
    null,
  )

  useEffect(() => {
    if (!seriesSlug || !status?.model || status.staleMembers === 0 || refreshed.has(seriesSlug)) return
    refreshed.add(seriesSlug)
    const old = status.oldChapters.length
    getTrpc()
      .characters.refreshEmbeddings.mutate(seriesSlug)
      .then(async (res) => {
        await refetch()
        toast.success(`Face model changed to ${status.modelLabel}`, {
          description:
            `Cast references updated (${res.embedded}). ` +
            (old > 0
              ? `${old} ${old === 1 ? 'chapter keeps' : 'chapters keep'} faces from the old model and their names; re-run Cast ID on a chapter to move it over.`
              : 'Every chapter is already on it.'),
        })
      })
      .catch((err) => {
        refreshed.delete(seriesSlug)
        reportError('Could not update the cast for the new face model', err)
      })
  }, [seriesSlug, status, refetch])

  return { status, refetch }
}

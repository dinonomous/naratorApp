import { useCallback, useMemo } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import type { PacingEmotion } from '~/features/narration/pacing.config'
import { useQuery } from './useQuery'

export type MusicTrackRow = RouterOutputs['music']['library'][number]

/**
 * The music library: which imported file scores which emotion.
 *
 * Global, like the bin it is tagged from — a track tagged once is available to
 * every chapter, which is the only shape that makes sense for a score.
 *
 * Each row carries what ffmpeg measured about the file (loudness, energy, the
 * gain a bed of it would play at), so the bin can show whether a track has been
 * measured rather than leaving the user to wonder why one plays louder.
 */
export function useMusicTracks() {
  const { data: tracks, refetch } = useQuery<MusicTrackRow[]>(() => getTrpc().music.library.query(), [], [])

  /** Emotions each asset is tagged for, for the bin's badges. */
  const byAsset = useMemo(() => {
    const map = new Map<string, MusicTrackRow[]>()
    for (const track of tracks) {
      const list = map.get(track.assetId)
      if (list) list.push(track)
      else map.set(track.assetId, [track])
    }
    return map
  }, [tracks])

  const tag = useCallback(
    async (assetId: string, emotion: PacingEmotion) => {
      await getTrpc().music.tag.mutate({ assetId, emotion })
      await refetch()
    },
    [refetch],
  )

  const untag = useCallback(
    async (assetId: string, emotion: PacingEmotion) => {
      await getTrpc().music.untag.mutate({ assetId, emotion })
      await refetch()
    },
    [refetch],
  )

  return { byAsset, tag, untag }
}

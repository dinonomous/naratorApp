import { useCallback } from 'react'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export type AudioLayerRow = RouterOutputs['video']['audioLayers']['list'][number]

/** The chapter's placed sounds — SFX, ambience — and the writes the editor makes to them. */
export function useAudioLayers(chapterId: number | undefined) {
  const {
    data: layers,
    setData: setLayers,
    loading,
    refetch,
  } = useQuery<AudioLayerRow[]>(
    chapterId !== undefined ? () => getTrpc().video.audioLayers.list.query({ chapterId }) : null,
    [chapterId],
    [],
  )

  /**
   * Applies a change locally first, then persists. Dragging a sound across a
   * seven-minute timeline should not wait on a round-trip per drop, and a
   * failed write refetches to put the truth back.
   */
  const patch = useCallback(
    async (
      id: number,
      values: {
        startSeconds?: number
        gain?: number
        track?: number
        /** null restores the whole file; see audio_layers.clip_seconds. */
        clipSeconds?: number | null
        fadeSeconds?: number
      },
    ) => {
      setLayers((prev) =>
        prev.map((l) =>
          l.id === id
            ? {
                ...l,
                startSeconds: values.startSeconds ?? l.startSeconds,
                gain: values.gain ?? l.gain,
                track: values.track ?? l.track,
                clipSeconds: values.clipSeconds !== undefined ? values.clipSeconds : l.clipSeconds,
                fadeSeconds: values.fadeSeconds ?? l.fadeSeconds,
              }
            : l,
        ),
      )
      try {
        await getTrpc().video.audioLayers.update.mutate({ id, ...values })
      } catch (err) {
        // The edit was applied optimistically above; refetch puts the layer back, and the user must be told why.
        reportError('Could not save the audio layer change', err)
        await refetch()
      }
    },
    [refetch, setLayers],
  )

  const remove = useCallback(
    async (id: number) => {
      setLayers((prev) => prev.filter((l) => l.id !== id))
      try {
        await getTrpc().video.audioLayers.remove.mutate(id)
      } finally {
        await refetch()
      }
    },
    [refetch, setLayers],
  )

  return { layers, loading, refetch, patch, remove }
}

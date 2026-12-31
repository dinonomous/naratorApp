import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { DEV_TOOLS, readLabelMode, writeLabelMode, type LabelMode } from './devTools'

type ChapterLabels = RouterOutputs['labelling']['chapter']
export type PanelLabels = ChapterLabels['panels'][number]

type Labelling = {
  seriesSlug: string
  chapterNumber: number
  byPanel: Map<number, PanelLabels>
  characters: { name: string; panelIndexes: number[] }[]
  labelledPanels: number
  reviewedPanels: number
  mode: LabelMode
  setMode: (mode: LabelMode) => void
  refetch: () => Promise<void>
}

const LabellingCtx = createContext<Labelling | null>(null)

/**
 * The chapter's labels, read once for every card under it (labelling.chapter). Outside a provider, or in a packaged
 * build, `useLabelling()` is null and the cards render as the product shows them.
 */
export function LabellingProvider({
  chapterId,
  reloadKey,
  children,
}: {
  chapterId: number | undefined
  reloadKey?: string
  children: React.ReactNode
}) {
  const [data, setData] = useState<ChapterLabels | null>(null)
  const [mode, setModeState] = useState<LabelMode>(readLabelMode)

  const refetch = useCallback(async () => {
    if (!DEV_TOOLS || !chapterId) return
    try {
      setData(await getTrpc().labelling.chapter.query({ chapterId }))
    } catch (err) {
      reportError('Loading labels', err, { toast: false })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reloadKey is a re-read signal (castId re-detected), not an input
  }, [chapterId, reloadKey])

  useEffect(() => {
    refetch()
  }, [refetch])

  const value = useMemo<Labelling | null>(() => {
    if (!DEV_TOOLS || !data) return null
    return {
      seriesSlug: data.seriesSlug,
      chapterNumber: data.chapterNumber,
      byPanel: new Map(data.panels.map((p) => [p.panelId, p])),
      characters: data.characters,
      labelledPanels: data.labelledPanels,
      reviewedPanels: data.reviewedPanels,
      mode,
      setMode: (m) => {
        writeLabelMode(m)
        setModeState(m)
      },
      refetch,
    }
  }, [data, mode, refetch])

  return <LabellingCtx.Provider value={value}>{children}</LabellingCtx.Provider>
}

export function useLabelling(): Labelling | null {
  return useContext(LabellingCtx)
}

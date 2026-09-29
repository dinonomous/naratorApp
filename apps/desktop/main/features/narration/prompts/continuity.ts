/**
 * Five-panel lookback continuity for narration (`formatPriorPanelsBlock`).
 * `VisionPanelFacts` is the row shape vision writes and narration reads.
 */

const DEFAULT_LOOKBACK = 5

export interface PanelFactsLike {
  panelId: number
  scene?: string | null
  continuity?: string | null
  environment?: string | null
  characterDialogue?: string | null
}

/** The vision_results row shape — written by vision, read back by narration. */
export interface VisionPanelFacts extends PanelFactsLike {
  isMeaningful: boolean
  extractionFailed: boolean
  skipReason: string | null
}

function priorPanelFacts(
  panelFacts: PanelFactsLike[],
  beforePanelId: number,
  window: number = DEFAULT_LOOKBACK,
): PanelFactsLike[] {
  if (beforePanelId <= 1 || panelFacts.length === 0) return []
  const lo = Math.max(1, beforePanelId - window)
  const hi = beforePanelId - 1
  return panelFacts
    .filter((pf) => pf.panelId >= lo && pf.panelId <= hi)
    .sort((a, b) => a.panelId - b.panelId)
}

/** Structured lookback for narration batches. */
export function formatPriorPanelsBlock(
  panelFacts: PanelFactsLike[],
  beforePanelId: number,
  window: number = DEFAULT_LOOKBACK,
): string {
  const prior = priorPanelFacts(panelFacts, beforePanelId, window)
  if (prior.length === 0) return ''

  const lines = ['## Prior panels (continue story flow — do not reset or re-introduce established beats)', '']
  for (const pf of prior) {
    lines.push(`### Panel ${pf.panelId}`)
    const fields: [string, string | null | undefined][] = [
      ['Scene', pf.scene],
      ['Continuity', pf.continuity],
      ['Dialogue', pf.characterDialogue],
      ['Environment', pf.environment],
    ]
    for (const [label, val] of fields) {
      const trimmed = (val || '').trim()
      if (trimmed) lines.push(`${label}: ${trimmed}`)
    }
    lines.push('')
  }
  return lines.join('\n').trim()
}

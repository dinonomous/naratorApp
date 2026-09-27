/**
 * Five-panel lookback continuity, shared by vision and narration.
 * `formatPanelSnapshot` feeds vision's rolling cross-batch window;
 * `formatPriorPanelsBlock` feeds narration.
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

function truncate(text: string, maxLen = 200): string {
  const t = (text || '').trim().replace(/\n/g, ' ')
  return t.length <= maxLen ? t : t.slice(0, maxLen - 3) + '...'
}

/** Compact snapshot for vision rolling context between batches. */
export function formatPanelSnapshot(pf: PanelFactsLike): string {
  const parts = [`Panel ${pf.panelId}`]
  const scene = truncate(pf.scene || '', 160)
  if (scene) parts.push(`Scene: ${scene}`)
  const continuity = truncate(pf.continuity || '', 120)
  if (continuity) parts.push(`Continuity: ${continuity}`)
  const environment = truncate(pf.environment || '', 80)
  if (environment) parts.push(`Environment: ${environment}`)
  const dialogue = truncate(pf.characterDialogue || '', 80)
  if (dialogue) parts.push(`Dialogue: ${dialogue}`)
  return parts.join(' | ')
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

/**
 * Ported from `app/prompts/continuity.py` — five-panel lookback continuity
 * shared by vision and narration. `formatPanelSnapshot` is used starting in
 * Phase 5 (vision's rolling cross-batch window); `formatPriorPanelsBlock` and
 * `buildBatchPacingBrief` aren't needed until Phase 6 (narration) but are
 * ported now since this file is small and self-contained — no reason to
 * revisit it later.
 */

export const DEFAULT_LOOKBACK = 5

const TIME_SKIP_RE = /\b(\d+\s*(?:months?|years?|weeks?|days?)\s+later|years?\s+ago|flashback|meanwhile)\b/i

export interface PanelFactsLike {
  panelId: number
  scene?: string | null
  continuity?: string | null
  environment?: string | null
  characterDialogue?: string | null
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

function dialogueLinesFromFacts(batchFacts: PanelFactsLike[]): string[] {
  const lines: string[] = []
  for (const pf of batchFacts) {
    const dlg = (pf.characterDialogue || '').trim()
    if (!dlg) continue
    for (const row of dlg.split('\n').slice(0, 4)) {
      const trimmed = row.trim()
      if (trimmed) lines.push(`P${pf.panelId} ${trimmed.slice(0, 90)}`)
    }
  }
  return lines
}

function timeSkipHints(batchFacts: PanelFactsLike[]): string[] {
  const hints: string[] = []
  for (const pf of batchFacts) {
    for (const field of ['characterDialogue', 'scene', 'continuity', 'environment'] as const) {
      const text = pf[field]
      if (typeof text === 'string') {
        const match = TIME_SKIP_RE.exec(text)
        if (match) {
          hints.push(`P${pf.panelId}: ${match[0]}`)
          break
        }
      }
    }
  }
  return hints
}

/** Compact flow/pacing hint from panel facts. */
export function buildBatchPacingBrief(
  batchFacts: PanelFactsLike[],
  personalityMode: string = 'ghost',
): string {
  if (batchFacts.length === 0) return ''

  const mode = (personalityMode || 'ghost').trim().toLowerCase()
  const lines = ['## Batch pacing (story flow — not panel captions)']

  const envBits: string[] = []
  for (const pf of batchFacts) {
    const env = (pf.environment || '').trim()
    if (env) envBits.push(`P${pf.panelId}: ${truncate(env, 60)}`)
  }
  if (envBits.length > 0) lines.push('Feeling arc: ' + envBits.slice(0, 6).join(' | '))

  const first = batchFacts[0]
  const last = batchFacts[batchFacts.length - 1]
  const openScene = (first.scene || '').trim()
  const closeScene = (last.scene || '').trim()
  if (openScene || closeScene) {
    if (batchFacts.length === 1 && openScene) {
      lines.push(`Action: ${truncate(openScene, 140)}`)
    } else {
      const parts: string[] = []
      if (openScene) parts.push(`opens P${first.panelId} (${truncate(openScene, 80)})`)
      if (closeScene && closeScene !== openScene) parts.push(`closes P${last.panelId} (${truncate(closeScene, 80)})`)
      if (parts.length > 0) lines.push('Action shift: ' + parts.join(' → '))
    }
  }

  const dlg = dialogueLinesFromFacts(batchFacts)
  if (dlg.length > 0) {
    lines.push(
      'Key dialogue (state its content in your own words when it drives the beat — ' +
        'do not read it back verbatim):',
    )
    lines.push(...dlg.slice(0, 4).map((row) => `  - ${row}`))
  }

  const hints = timeSkipHints(batchFacts)
  if (hints.length > 0) {
    lines.push('Time jump hint:')
    lines.push(...hints.slice(0, 2).map((h) => `  - ${h}`))
  } else {
    lines.push("Time jump: none detected — do NOT say 'months later' or flash-forward without evidence.")
  }

  if (mode === 'witness') {
    lines.push(
      '',
      'Retell as one flowing story — panel IDs are backend structure, not narration beats.',
      'Bridge context the viewer would miss; skip panels where nothing changes.',
    )
  } else if (mode === 'riot') {
    lines.push(
      '',
      'Find the setup and the punchline in this batch — they are usually two adjacent panels.',
      'The reaction-face panel is the punchline: it gets its own short line, never "".',
      'Pick the FEW panels here that hand you a trigger (gap, face, disproportion, exact object,',
      'callback, drop). Swing on those. Narrate every other panel straight, plain and fast.',
      'Roughly one swing every four or five panels. Do not force a joke onto a panel that has none.',
    )
  } else if (mode === 'descent') {
    lines.push(
      '',
      'Clinical third-person flow. Ordinary sentences around the wrong final word.',
      'Use "narration": "" on hold/duplicate panels. Never caption the frame.',
    )
  } else {
    lines.push(
      '',
      'Write causal story flow across the batch. Plain sentences, one clear thought per line.',
      'Use "narration": "" on hold/duplicate panels. Never caption the frame.',
    )
  }
  return lines.join('\n')
}

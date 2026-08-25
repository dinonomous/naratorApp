/**
 * Parser for node 1's (`narrate`) output contract: continuous prose with
 * inline `<n>` markers, `n` being `panel_id` — replaces the old
 * `{chunks: [{panel_id, narration, ...}]}` JSON shape.
 *
 * The JSON shape was the suspected cause of per-panel summarizing: a schema
 * naming a `narration` field next to a `panel_id` slot invites the model to
 * fill each slot independently, producing 20 captions instead of one
 * continuous telling. Plain prose with markers removes that pressure — the
 * model writes a story and stamps where each beat lands.
 *
 * A panel simply not mentioned is the new "skip" (maps onto the old
 * `narration: ""` — video.ts already cuts empty-narration panels from the
 * render, unchanged by this).
 */

export interface ParsedPanelNarration {
  panelId: number
  narration: string
}

export interface PanelMarkerParseResult {
  /** One entry per marker actually found for an expected id, last-mention wins, sorted by panelId. */
  panels: ParsedPanelNarration[]
  /** Marker ids the model emitted that weren't in this batch — hallucinated or misremembered. */
  droppedIds: number[]
}

const MARKER_RE = /<(\d+)>/g

/**
 * Splits `text` on `<n>` markers. Prose before the first marker belongs to
 * no panel and is discarded (the model narrating a preamble before its first
 * tag). A later `<n>` for the same id overwrites an earlier one — "last
 * mention wins" matches how a model self-corrects mid-completion.
 */
export function parsePanelMarkers(text: string, expectedIds: Set<number>): PanelMarkerParseResult {
  const matches = [...text.matchAll(MARKER_RE)]
  const byId = new Map<number, string>()
  const droppedIds: number[] = []

  for (let i = 0; i < matches.length; i++) {
    const m = matches[i]
    const id = Number(m[1])
    const start = m.index! + m[0].length
    const end = i + 1 < matches.length ? matches[i + 1].index! : text.length
    const segment = text.slice(start, end).trim()

    if (!expectedIds.has(id)) {
      droppedIds.push(id)
      continue
    }
    byId.set(id, segment)
  }

  const panels = [...byId.entries()]
    .map(([panelId, narration]) => ({ panelId, narration }))
    .sort((a, b) => a.panelId - b.panelId)

  return { panels, droppedIds }
}

/**
 * The shape `graph.ts`'s `postprocess` actually wants: every expected panel
 * present, defaulting to `''` (skip) when the model didn't mention it —
 * matches the old chunk array's guarantee of one entry per panel without
 * requiring the model to emit empty markers for panels it has nothing to say
 * about.
 */
export function toNarrationByPanel(text: string, expectedIds: number[]): Map<number, string> {
  const { panels } = parsePanelMarkers(text, new Set(expectedIds))
  const map = new Map<number, string>()
  for (const id of expectedIds) map.set(id, '')
  for (const p of panels) map.set(p.panelId, p.narration)
  return map
}

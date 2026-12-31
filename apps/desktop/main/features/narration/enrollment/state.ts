/**
 * The state cast resolution shows the model, and how its answer is forced back
 * onto the group list.
 *
 * Pure — no DB, no LLM, no `~/` imports — so `tools/checks/resolveGroups.check.ts`
 * runs it under plain tsc + node. Same split as faceVector vs faceMatch: the
 * decision worth testing is separated from what fetches its inputs.
 */

export interface GroupState {
  id: number
  /** The group's chapter-local label: what vision wrote for this person (`#3`). */
  tag: string
  faceCount: number
  /** Every panel index this person was detected in. */
  panels: number[]
  /** Panels holding exactly one face — where the prose is unambiguous. */
  soloPanels: number[]
}

export interface PanelState {
  index: number
  narration: string
  scene: string
  dialogue: string
  /** For each group tag here, names already confidently on OTHER faces in this panel — excluded for that group. */
  namedFacesByGroup: Record<string, string[]>
  /** Tags of the groups with a face in this panel: two tags in one panel are two different people. */
  groupsPresent: string[]
}

export interface ResolutionState {
  knownCast: { name: string; description: string }[]
  groups: GroupState[]
  panels: PanelState[]
}

export type Decision =
  | {
      tag: string
      groupId: number
      action: 'name'
      name: string
      description: string
      evidence: string
      canonicalName?: string
      canonicalEvidence?: string
    }
  | { tag: string; groupId: number; action: 'ignore'; evidence: string }

/**
 * Builds the model's whole view of the chapter. Pure: every input is passed in,
 * so `tools/checks/resolveGroups.check.ts` drives it without a DB.
 *
 * Only panels that contain a group are included. Jev's and Gemini's shared
 * failure mode is accuracy falling as irrelevant state grows, and a chapter's
 * other forty panels are irrelevant to "who is in these groups".
 */
export function buildResolutionState(input: {
  knownCast: { name: string; description: string }[]
  groups: { id: number; tag: string; faceIds: number[]; panelIndexes: number[] }[]
  /** Faces per panel index, for the solo test and co-present names. */
  facesByPanel: Map<number, { id: number; name: string | null }[]>
  narrationByPanel: Map<number, string>
  visionByPanel: Map<number, { scene: string | null; dialogue: string | null }>
}): ResolutionState {
  const groups: GroupState[] = input.groups.map((g) => ({
    id: g.id,
    tag: g.tag,
    faceCount: g.faceIds.length,
    panels: [...new Set(g.panelIndexes)].sort((a, b) => a - b),
    soloPanels: [...new Set(g.panelIndexes)].filter((p) => (input.facesByPanel.get(p) ?? []).length === 1).sort((a, b) => a - b),
  }))

  const faceIdsByTag = new Map(input.groups.map((g) => [g.tag, new Set(g.faceIds)] as const))
  const wanted = new Set(groups.flatMap((g) => g.panels))
  const panels: PanelState[] = [...wanted]
    .sort((a, b) => a - b)
    .map((index) => {
      const vision = input.visionByPanel.get(index)
      const faces = input.facesByPanel.get(index) ?? []
      const present = groups.filter((g) => g.panels.includes(index))
      const namedFacesByGroup: Record<string, string[]> = {}
      for (const g of present) {
        const own = faceIdsByTag.get(g.tag) ?? new Set<number>()
        namedFacesByGroup[g.tag] = [...new Set(faces.filter((f) => f.name && !own.has(f.id)).map((f) => f.name!))]
      }
      return {
        index,
        narration: input.narrationByPanel.get(index)?.trim() ?? '',
        scene: vision?.scene?.trim() ?? '',
        dialogue: vision?.dialogue?.trim() ?? '',
        namedFacesByGroup,
        groupsPresent: present.map((g) => g.tag),
      }
    })

  return { knownCast: input.knownCast, groups, panels }
}

/** Reject incomplete answers before any decision is applied; omission is not an explicit ignore. */
export function reconcileDecisions(state: ResolutionState, raw: { decisions?: unknown }): Decision[] {
  const groupOf = new Map(state.groups.map((g) => [g.tag, g.id] as const))
  const byTag = new Map<string, Decision>()
  const list = Array.isArray(raw.decisions) ? raw.decisions : []

  for (const entry of list as Record<string, unknown>[]) {
    const tag = String(entry?.tag ?? '').trim()
    if (!groupOf.has(tag) || byTag.has(tag)) throw new Error(`Unknown or duplicate cast decision: ${tag}`)
    const groupId = groupOf.get(tag)!
    const name = String(entry?.name ?? '').trim()
    const evidence = String(entry?.evidence ?? '').trim()
    if (entry?.action === 'name' && name) {
      byTag.set(tag, {
        tag,
        groupId,
        action: 'name',
        name,
        description: String(entry?.description ?? '').trim(),
        evidence,
        canonicalName: String(entry?.canonicalName ?? '').trim(),
        canonicalEvidence: String(entry?.canonicalEvidence ?? '').trim(),
      })
    } else if (entry?.action === 'ignore') {
      byTag.set(tag, { tag, groupId, action: 'ignore', evidence })
    } else {
      throw new Error(`Incomplete cast decision for ${tag}`)
    }
  }

  const missing = [...groupOf.keys()].filter((tag) => !byTag.has(tag))
  if (missing.length) throw new Error(`Missing cast decisions: ${missing.join(', ')}`)
  return [...groupOf.keys()].map((tag) => byTag.get(tag)!)
}

/** Structured-output accept check: every group tag appears exactly once and every decision is complete. */
export function acceptDecisions(state: ResolutionState): (raw: unknown) => boolean {
  return (raw) => {
    try {
      reconcileDecisions(state, raw as { decisions?: unknown })
      return true
    } catch {
      return false
    }
  }
}

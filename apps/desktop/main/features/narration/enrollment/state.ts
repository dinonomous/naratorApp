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
  /** The group's chapter-local label: what vision wrote as the speaker and the narration as `{#3|…}`. */
  tag: string
  /** The narrator's description of this person, when it tagged them. */
  description: string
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
  /** Names already confidently on OTHER faces here — excluded for every group. */
  namedFaces: string[]
  /** Tags of the groups with a face in this panel: two tags in one panel are two different people. */
  groupsPresent: string[]
}

/** A tag the narrator wrote for someone with no face group (`n1`, or a `#N` that matches no undecided group). */
export interface ExtraTagState {
  tag: string
  description: string
  panels: number[]
}

export interface ResolutionState {
  knownCast: { name: string; description: string }[]
  groups: GroupState[]
  extraTags: ExtraTagState[]
  panels: PanelState[]
}

/** `groupId` is null for an extra tag: it names text only, never a face. */
export type Decision =
  | { tag: string; groupId: number | null; action: 'name'; name: string; description: string; evidence: string }
  | { tag: string; groupId: number | null; action: 'ask'; candidates: string[]; evidence: string }
  | { tag: string; groupId: number | null; action: 'ignore'; evidence: string }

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
  groups: { id: number; tag: string; description?: string; faceIds: number[]; panelIndexes: number[] }[]
  extraTags?: ExtraTagState[]
  /** Faces per panel index, for the solo test and co-present names. */
  facesByPanel: Map<number, { id: number; name: string | null }[]>
  narrationByPanel: Map<number, string>
  visionByPanel: Map<number, { scene: string | null; dialogue: string | null }>
}): ResolutionState {
  const groups: GroupState[] = input.groups.map((g) => ({
    id: g.id,
    tag: g.tag,
    description: g.description ?? '',
    faceCount: g.faceIds.length,
    panels: [...new Set(g.panelIndexes)].sort((a, b) => a - b),
    soloPanels: [...new Set(g.panelIndexes)].filter((p) => (input.facesByPanel.get(p) ?? []).length === 1).sort((a, b) => a - b),
  }))

  const extraTags = input.extraTags ?? []
  const wanted = new Set([...groups.flatMap((g) => g.panels), ...extraTags.flatMap((t) => t.panels)])
  const panels: PanelState[] = [...wanted]
    .sort((a, b) => a - b)
    .map((index) => {
      const ownFaceIds = new Set(input.groups.filter((g) => g.panelIndexes.includes(index)).flatMap((g) => g.faceIds))
      const vision = input.visionByPanel.get(index)
      return {
        index,
        narration: input.narrationByPanel.get(index)?.trim() ?? '',
        scene: vision?.scene?.trim() ?? '',
        dialogue: vision?.dialogue?.trim() ?? '',
        namedFaces: [...new Set((input.facesByPanel.get(index) ?? []).filter((f) => f.name && !ownFaceIds.has(f.id)).map((f) => f.name!))],
        groupsPresent: groups.filter((g) => g.panels.includes(index)).map((g) => g.tag),
      }
    })

  return { knownCast: input.knownCast, groups, extraTags, panels }
}

/**
 * Forces the model's answer back onto the tag list: one decision per group and per extra tag, keyed by tag.
 *
 * A tag the model skipped becomes `ignore`, and a duplicate decision is dropped: "decide nothing" must be a
 * safe outcome, since an unnamed person costs one question while a name attached to the wrong group is
 * permanent. A `name` with no name is an ignore — there is nothing to apply — and an `ask` with no candidate
 * is too: a question with nothing to choose from is the model saying the story never names them.
 */
export function reconcileDecisions(state: ResolutionState, raw: { decisions?: unknown }): Decision[] {
  const groupOf = new Map<string, number | null>([
    ...state.groups.map((g) => [g.tag, g.id] as const),
    ...state.extraTags.map((t) => [t.tag, null] as const),
  ])
  const byTag = new Map<string, Decision>()
  const list = Array.isArray(raw.decisions) ? raw.decisions : []

  for (const entry of list as Record<string, unknown>[]) {
    const tag = String(entry?.tag ?? '').trim()
    if (!groupOf.has(tag) || byTag.has(tag)) continue
    const groupId = groupOf.get(tag) ?? null
    const name = String(entry?.name ?? '').trim()
    const evidence = String(entry?.evidence ?? '').trim()
    const candidates = [
      ...new Set((Array.isArray(entry?.candidates) ? entry.candidates : []).map((c) => String(c).trim()).filter(Boolean)),
    ].slice(0, 4)
    if (entry?.action === 'name' && name) {
      byTag.set(tag, { tag, groupId, action: 'name', name, description: String(entry?.description ?? '').trim(), evidence })
    } else if (entry?.action === 'ask' && candidates.length > 0) {
      byTag.set(tag, { tag, groupId, action: 'ask', candidates, evidence })
    } else {
      byTag.set(tag, { tag, groupId, action: 'ignore', evidence })
    }
  }

  return [...groupOf].map(
    ([tag, groupId]) => byTag.get(tag) ?? { tag, groupId, action: 'ignore' as const, evidence: 'no decision returned' },
  )
}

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
  groupsPresent: number[]
}

export interface ResolutionState {
  knownCast: { name: string; description: string }[]
  groups: GroupState[]
  panels: PanelState[]
}

export type Decision =
  | { groupId: number; action: 'name'; name: string; description: string; evidence: string }
  | { groupId: number; action: 'ignore'; name?: undefined; description?: undefined; evidence: string }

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
  groups: { id: number; faceIds: number[]; panelIndexes: number[] }[]
  /** Faces per panel index, for the solo test and co-present names. */
  facesByPanel: Map<number, { id: number; name: string | null }[]>
  narrationByPanel: Map<number, string>
  visionByPanel: Map<number, { scene: string | null; dialogue: string | null }>
}): ResolutionState {
  const groups: GroupState[] = input.groups.map((g) => ({
    id: g.id,
    faceCount: g.faceIds.length,
    panels: [...new Set(g.panelIndexes)].sort((a, b) => a - b),
    soloPanels: [...new Set(g.panelIndexes)]
      .filter((p) => (input.facesByPanel.get(p) ?? []).length === 1)
      .sort((a, b) => a - b),
  }))

  const wanted = new Set(groups.flatMap((g) => g.panels))
  const panels: PanelState[] = [...wanted]
    .sort((a, b) => a - b)
    .map((index) => {
      const ownFaceIds = new Set(
        input.groups.filter((g) => g.panelIndexes.includes(index)).flatMap((g) => g.faceIds),
      )
      const vision = input.visionByPanel.get(index)
      return {
        index,
        narration: input.narrationByPanel.get(index)?.trim() ?? '',
        scene: vision?.scene?.trim() ?? '',
        dialogue: vision?.dialogue?.trim() ?? '',
        namedFaces: [
          ...new Set(
            (input.facesByPanel.get(index) ?? [])
              .filter((f) => f.name && !ownFaceIds.has(f.id))
              .map((f) => f.name!),
          ),
        ],
        groupsPresent: groups.filter((g) => g.panels.includes(index)).map((g) => g.id),
      }
    })

  return { knownCast: input.knownCast, groups, panels }
}

/**
 * Forces the model's answer back onto the group list.
 *
 * A group the model skipped becomes `ignore`, and a duplicate decision is
 * dropped: "decide nothing" must be a safe outcome, since an unnamed group
 * costs one re-run while a name attached to the wrong group is permanent. A
 * named action with no name is also an ignore — there is nothing to apply.
 */
export function reconcileDecisions(state: ResolutionState, raw: { decisions?: unknown }): Decision[] {
  const byId = new Map<number, Decision>()
  const list = Array.isArray(raw.decisions) ? raw.decisions : []

  for (const entry of list as Record<string, unknown>[]) {
    const groupId = Number(entry?.groupId)
    if (!state.groups.some((g) => g.id === groupId) || byId.has(groupId)) continue
    const name = String(entry?.name ?? '').trim()
    const evidence = String(entry?.evidence ?? '').trim()
    // A blank name is an ignore whatever the action says, and an action of
    // anything but `name` is an ignore whatever the name says.
    byId.set(
      groupId,
      entry?.action === 'name' && name
        ? { groupId, action: 'name', name, description: String(entry?.description ?? '').trim(), evidence }
        : { groupId, action: 'ignore', evidence },
    )
  }

  return state.groups.map(
    (g) => byId.get(g.id) ?? { groupId: g.id, action: 'ignore' as const, evidence: 'no decision returned' },
  )
}

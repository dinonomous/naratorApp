import log from '~/core/logger'
import { LLMService } from '~/shared/llm/llmService'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'
import { groupLabels, parseTags } from '../tags'
import { RESOLVE_GROUPS_SYSTEM, ResolveGroupsSchema } from './prompts'
import { buildResolutionState, reconcileDecisions, type Decision } from './state'

export * from './state'

/**
 * Names a chapter's face groups from its prose. Phase 2 of face grouping.
 *
 * Lives under narration, not cast, because it is TEXT-ONLY: it reads groups and
 * narration through repositories and imports nothing from `features/cast/`, so
 * no feature cycle forms and no image is ever sent. `features/cast` applies the
 * decisions — including the descriptor guard, which lives with the registry.
 *
 * ONE call per chapter, not one per group. Groups have to be decided against
 * each other: co-presence is what separates two characters who always appear
 * together, and it is invisible to a per-group call.
 */

/** Reads the chapter and asks the model. Returns one decision per group. */
export async function resolveChapterGroups(chapterId: number, seriesSlug: string, signal?: AbortSignal): Promise<Decision[]> {
  const panels = panelsRepo.listPanelsByChapter(chapterId)
  const indexById = new Map(panels.map((p) => [p.id, p.panelIndex]))

  const allGroups = faceGroupsRepo.listByChapter(chapterId)
  const labels = groupLabels(allGroups.map(({ group }) => group.id))
  const unresolved = allGroups.filter(({ group, faces }) => group.status === 'unresolved' && faces.length > 0)
  const narrationRows = narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE)
  // The template is the evidence: `{#3|…}` says which person a line is about. Rendered text has lost that.
  const narrationByPanel = new Map(narrationRows.map((n) => [n.panelIndex, n.template ?? n.text]))

  // The chapter's name tags. One whose group is being decided here rides on that group; the rest — the
  // narrator's own `n1`, or a `#N` with no undecided group behind it — are decided as extra tags.
  const tags = chapterTagsRepo.listByChapter(chapterId).filter((t) => t.status === 'open')
  const groupTags = new Set(unresolved.map(({ group }) => labels.get(group.id)))
  const extraTags = tags
    .filter((t) => !groupTags.has(t.tag))
    .map((t) => ({
      tag: t.tag,
      description: t.description,
      panels: [...narrationByPanel].filter(([, text]) => parseTags(text).some((m) => m.id === t.tag)).map(([index]) => index),
    }))
  if (unresolved.length === 0 && extraTags.length === 0) return []

  const facesByPanel = new Map<number, { id: number; name: string | null }[]>()
  for (const [panelId, faces] of panelFacesRepo.listByPanelIds(panels.map((p) => p.id))) {
    const index = indexById.get(panelId)
    if (index !== undefined)
      facesByPanel.set(
        index,
        faces.map((f) => ({ id: f.id, name: f.name })),
      )
  }

  const state = buildResolutionState({
    knownCast: castRepo.listCastMembersBySeries(seriesSlug).map((m) => ({ name: m.name, description: m.description })),
    groups: unresolved.map(({ group, faces }) => ({
      id: group.id,
      tag: labels.get(group.id) ?? `#${group.id}`,
      description: tags.find((t) => t.tag === labels.get(group.id))?.description ?? '',
      faceIds: faces.map((f) => f.id),
      panelIndexes: faces.map((f) => indexById.get(f.panelId)).filter((i): i is number => i !== undefined),
    })),
    extraTags,
    facesByPanel,
    narrationByPanel,
    visionByPanel: new Map(
      visionResultsRepo
        .listLatestVisionResultsByChapter(chapterId)
        .map((v) => [v.panelIndex, { scene: v.scene, dialogue: v.characterDialogue }]),
    ),
  })

  // Every group is present but nothing was written about any of them — vision
  // and narration have not run. Asking anyway would hand the model empty state
  // and get back plausible names, which is the failure this whole design
  // replaced. Refuse instead.
  if (state.panels.every((p) => !p.narration && !p.scene && !p.dialogue)) {
    throw new Error(
      `Chapter ${chapterId} has no narration or vision text for the panels these faces appear in — ` +
        `run vision and narration before resolving the cast.`,
    )
  }

  const llm = new LLMService({
    slot: 'general',
    signal,
    label: 'castResolve',
    // Thinking forced OFF, whatever the general slot says. Capping it looked
    // like free money — out=19237 against in=7911 for 41 one-line answers is
    // mostly reasoning nobody reads — but
    // the cap is on the whole completion, and at 'low' the model stopped
    // emitting decisions partway: 16 of 41 groups came back absent. The state
    // is what needs shrinking, not the model's room to answer.
    thinking: 'off',
  })
  const answer = await llm.generateParsed(`${RESOLVE_GROUPS_SYSTEM}\n\n## Chapter\n${JSON.stringify(state, null, 1)}`, ResolveGroupsSchema)
  const decisions = reconcileDecisions(state, answer)
  const returned = Array.isArray(answer.decisions) ? answer.decisions.length : 0
  const wanted = state.groups.length + state.extraTags.length
  if (returned < wanted) {
    log.warn(
      `[Cast Resolve] model returned ${returned} decisions for ${wanted} tags — ` +
        `the missing ones default to ignore. A truncated answer looks exactly like a confident "no".`,
    )
  }

  const named = decisions.filter((d) => d.action !== 'ignore')
  const asked = decisions.filter((d) => d.action === 'ask')
  log.info(
    `[Cast Resolve] ${seriesSlug} chapter ${chapterId}: ${state.groups.length} groups + ${state.extraTags.length} extra tags -> ` +
      `${named.length - asked.length} named, ${asked.length} asked, ${decisions.length - named.length} ignored`,
  )
  // Evidence only for what it decided to name or ask: a wrong name is what needs
  // auditing, and printing 40 reasons for "ignore" buries it.
  for (const d of named) {
    const what = d.action === 'name' ? `"${d.name}"` : `[${d.candidates.join(' | ')}]`
    log.info(`[Cast Resolve]   ${d.tag} ${d.action} ${what}${d.evidence ? ` — ${d.evidence}` : ''}`)
  }
  return decisions
}

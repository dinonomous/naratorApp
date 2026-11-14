/**
 * Builds the castResolve prompt for one chapter from a COPY of app.db and writes it to a file. No model call.
 *
 *   pnpm exec tsc -p tools/evals/tsconfig.json
 *   node node_modules/.cache/evals/tools/evals/cast-resolve-prompt.js --db /path/to/COPY-of-app.db \
 *     --series raising-villains-the-right-way --chapter 47 --undecided 3532,3533,3534,3535,3537 --out cast-resolve-ch47.txt
 *
 * The text is exactly what resolveChapterGroups (narration/enrollment/resolveGroups.ts) sends: the system message, then the
 * state from buildResolutionState, as ONE message. The row reading below mirrors that function (it also builds an LLMService,
 * so it cannot run here). `--undecided` replays the question as it was BEFORE a person named those groups: the groups count as
 * unresolved, their faces carry no name, and the cast members that exist only because of them are left out of KNOWN CAST.
 * Narration and vision text are whatever the copy holds now, so lines re-rendered since the naming may already carry names.
 */
import './plainMain'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { inArray } from 'drizzle-orm'
import * as schema from '../../main/shared/db/schema'
import { setDb } from '../../main/shared/db/connection'
import * as castRepo from '../../main/shared/db/repository/castMembers'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as chapterTagsRepo from '../../main/shared/db/repository/chapterTags'
import * as faceGroupsRepo from '../../main/shared/db/repository/faceGroups'
import * as narrationResultsRepo from '../../main/shared/db/repository/narrationResults'
import * as panelFacesRepo from '../../main/shared/db/repository/panelFaces'
import * as panelsRepo from '../../main/shared/db/repository/panels'
import * as visionResultsRepo from '../../main/shared/db/repository/visionResults'
import { DEFAULT_LANGUAGE } from '../../main/shared/language'
import { buildResolveGroupsPrompt } from '../../main/features/narration/enrollment/prompts'
import { buildResolutionState } from '../../main/features/narration/enrollment/state'
import { groupLabels, parseTags } from '../../main/features/narration/tags'

const arg = (name: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing --${name}`)
  return process.argv[i + 1]
}
const dbPath = path.resolve(arg('db'))
const slug = arg('series')
const chapterNumber = Number(arg('chapter'))
const outFile = arg('out')
const undecided = new Set(arg('undecided').split(',').map(Number))
if (dbPath.startsWith(path.join(os.homedir(), '.config') + path.sep)) throw new Error('--db must be a COPY of app.db, not the live file')

const db = drizzle(new Database(dbPath, { readonly: true }), { schema })
setDb(db)

const chapter = chaptersRepo.getChapterByNumber(slug, chapterNumber)
if (!chapter) throw new Error(`no chapter ${chapterNumber} in series "${slug}"`)
const panels = panelsRepo.listPanelsByChapter(chapter.id)
const indexById = new Map(panels.map((p) => [p.id, p.panelIndex]))

const allGroups = faceGroupsRepo.listByChapter(chapter.id)
const missing = [...undecided].filter((id) => !allGroups.some(({ group }) => group.id === id))
if (missing.length) throw new Error(`groups not in this chapter: ${missing.join(', ')}`)
const labels = groupLabels(allGroups.map(({ group }) => group.id))
const unresolved = allGroups.filter(({ group, faces }) => (group.status === 'unresolved' || undecided.has(group.id)) && faces.length > 0)
const narrationRows = narrationResultsRepo.listLatestNarrationResultsByChapter(chapter.id, DEFAULT_LANGUAGE)
const narrationByPanel = new Map(narrationRows.map((n) => [n.panelIndex, n.template ?? n.text]))

const tags = chapterTagsRepo.listByChapter(chapter.id)
const groupTags = new Set(unresolved.map(({ group }) => labels.get(group.id)))
const extraTags = tags
  .filter((t) => t.status === 'open' && !groupTags.has(t.tag))
  .map((t) => ({
    tag: t.tag,
    description: t.description,
    panels: [...narrationByPanel].filter(([, text]) => parseTags(text).some((m) => m.id === t.tag)).map(([index]) => index),
  }))

const undecidedFaces = new Set(allGroups.filter(({ group }) => undecided.has(group.id)).flatMap(({ faces }) => faces.map((f) => f.id)))
const facesByPanel = new Map<number, { id: number; name: string | null }[]>()
for (const [panelId, faces] of panelFacesRepo.listByPanelIds(panels.map((p) => p.id))) {
  const index = indexById.get(panelId)
  if (index !== undefined)
    facesByPanel.set(
      index,
      faces.map((f) => ({ id: f.id, name: undecidedFaces.has(f.id) ? null : f.name })),
    )
}

// A member whose every group is in the undecided set exists only because a person named them.
const memberIds = allGroups.flatMap(({ group }) => (undecided.has(group.id) && group.castMemberId !== null ? [group.castMemberId] : []))
const memberGroups = memberIds.length
  ? db.select().from(schema.faceGroups).where(inArray(schema.faceGroups.castMemberId, memberIds)).all()
  : []
const onlyFromUndecided = new Set(
  memberIds.filter((id) => memberGroups.filter((g) => g.castMemberId === id).every((g) => undecided.has(g.id))),
)

const state = buildResolutionState({
  knownCast: castRepo
    .listCastMembersBySeries(slug)
    .filter((m) => !onlyFromUndecided.has(m.id))
    .map((m) => ({ name: m.name, description: m.description })),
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
      .listLatestVisionResultsByChapter(chapter.id)
      .map((v) => [v.panelIndex, { scene: v.scene, dialogue: v.characterDialogue }]),
  ),
})

const { system, user } = buildResolveGroupsPrompt(state)
// The split the app sends, printed the way narrate-next.ts prints one.
const prompt = `SYSTEM:\n${system}\n\nUSER:\n${user}`
fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true })
fs.writeFileSync(outFile, prompt)
console.log(
  `${slug} ch${chapterNumber}: ${state.groups.length} groups (${state.groups.map((g) => g.tag).join(' ')}), ${state.extraTags.length} extra tags, ` +
    `${state.knownCast.length} known cast, ${state.panels.length} panels, ${prompt.length} chars -> ${outFile}`,
)

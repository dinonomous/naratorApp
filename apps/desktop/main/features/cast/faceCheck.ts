import sharp from 'sharp'
import { z } from 'zod'
import log from '~/core/logger'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { panelFacesToTags } from '~/shared/media/panelAnnotate'
import { panelCropCachedFile } from '~/shared/media/panelImage'
import { resolvePath } from '~/shared/storage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import type { Panel, PanelFace } from '~/shared/db/schema'
import type { StageRunContext } from '~/pipeline/types'
import { groupChapterFaces } from './castIdentify'
import { suspectReferences } from './castFaces'
import { embeddingModel } from './faceEmbedding'
import { FACE_CHECK } from './faceCheck.config'
import { actionsFrom, batchFaces, candidatesFor, disputedFaces, uncertainFaces, type Asked } from './faceCheckPlan'
import { loadRankingGallery } from './faceIndex'
import { centreVector, fromBlob, pickReferenceFaces, rankMembers } from './faceVector'

/**
 * Plan 37 C2: a model's second look at the names castId was unsure of. A `faceCheck` request on the vision slot (an
 * agent scope sends it to the MCP queue, otherwise it goes to the slot's API model). Run by the castId handler in
 * pipeline/run.ts, and only while the series job's policy says `faceCheck: true`: a button that re-identifies a
 * chapter must never start a paid request.
 *
 * It changes `name` and the check columns only. `auto_name` stays castId's, `rejected_name` stays a person's, and no
 * reference is enrolled from an answer: the model's word never enters the gallery.
 */

export const FaceCheckSchema = z.object({
  answers: z.array(z.object({ face: z.number().int(), choice: z.enum(['A', 'B', 'C', 'new', 'unsure']), reason: z.string() })),
})

const SYSTEM =
  'You check who a character is in a webtoon. Each numbered face is boxed on its panel; the panels before and after are ' +
  'shown for continuity (same clothes, same scene, the person who was just speaking). For each face you get a reference ' +
  'sheet of candidates A, B and C, each a row of known faces. Answer with the candidate it is, "new" when it is none of ' +
  'them, or "unsure" when you cannot tell. Hair colour, scars, eyewear and clothes outweigh face shape, which the art ' +
  'style blurs. Never guess: "unsure" leaves the face as it is. One short reason per face.'

/** Which of the chapter's names to check, from the stored rows: pure rule in faceCheckPlan.ts. */
function uncertainOnes(ctx: StageRunContext, faces: PanelFace[]) {
  const before = new Set(
    panelFacesRepo
      .listPoolFaces(ctx.seriesSlug, embeddingModel())
      .filter((f) => f.name && f.chapterNumber < ctx.chapterNumber)
      .map((f) => (f.name as string).trim().toLowerCase()),
  )
  return uncertainFaces(faces, { gapBelow: FACE_CHECK.gapBelow, knownBefore: before, limit: FACE_CHECK.perChapter })
}

/** A candidate's sheet row: up to `refsPerCandidate` gallery faces, spread over its poses, none the gallery itself disowns. */
function referenceFiles(seriesSlug: string, memberName: string, mean: Float32Array, leaning: Set<number>): string[] {
  const member = castRepo.findByNameOrAlias(seriesSlug, memberName)
  const refs = member ? castRepo.listRefs(member.id).filter((r) => r.embedding && !leaning.has(r.id)) : []
  return pickReferenceFaces(
    refs,
    (r) => ({ panelId: r.id, x1: 0, y1: 0, x2: 0, y2: 0 }),
    (r) => fromBlob(r.embedding as Buffer),
    mean,
    FACE_CHECK.refsPerCandidate,
  ).flatMap((r) => resolvePath(r.assetId) ?? [])
}

/** One image: a row per candidate, labelled A, B, C, its reference faces beside it. */
async function referenceSheet(rows: string[][]): Promise<string> {
  const { thumbPx: t, refsPerCandidate: n } = FACE_CHECK
  const label = Math.round(t * 0.4)
  const layers = await Promise.all(
    rows.flatMap((files, r) =>
      files.map(async (file, c) => ({
        input: await sharp(file).resize(t, t, { fit: 'cover' }).jpeg().toBuffer(),
        left: label + c * t,
        top: r * t,
      })),
    ),
  )
  const letters = rows
    .map(
      (_, r) =>
        `<text x="${label / 2}" y="${r * t + t / 2 + label / 3}" font-size="${label}" font-family="sans-serif" font-weight="bold" text-anchor="middle" fill="black">${'ABC'[r]}</text>`,
    )
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${label + n * t}" height="${rows.length * t}">${letters}</svg>`
  const png = await sharp({ create: { width: label + n * t, height: rows.length * t, channels: 3, background: '#fff' } })
    .composite([...layers, { input: Buffer.from(svg), left: 0, top: 0 }])
    .jpeg({ quality: 85 })
    .toBuffer()
  return `data:image/jpeg;base64,${png.toString('base64')}`
}

/**
 * Asks about this chapter's uncertain names and applies the answers. Never throws except for a Stop: castId does not
 * fail the pipeline, and a missing key or a model that cannot answer leaves every name as castId gave it.
 */
export async function faceCheckChapter(
  ctx: StageRunContext,
  only?: number[],
): Promise<{ asked: number; changed: number; changedPanels: number[] }> {
  const gallery = loadRankingGallery(ctx.seriesSlug)
  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  const byPanel = panelFacesRepo.listByPanelIds(panels.map((p) => p.id))
  const faces = [...byPanel.values()].flat()
  // `only` = faces a vision dispute named (C3): asked whatever the uncertainty rule says.
  const uncertain = gallery ? (only ? only.map((id) => ({ id })) : uncertainOnes(ctx, faces)) : []
  if (!gallery || uncertain.length === 0) return { asked: 0, changed: 0, changedPanels: [] }

  const leaning = new Set(suspectReferences(ctx.seriesSlug).map((s) => s.refId))
  const faceById = new Map(faces.map((f) => [f.id, f]))
  const requests = batchFaces(
    uncertain.map((u) => faceById.get(u.id)!),
    FACE_CHECK.perRequest,
  )
  let asked = 0
  let changed = 0
  let regroup = false
  const changedPanels = new Set<number>()
  for (const batch of requests) {
    ctx.signal.throwIfAborted()
    try {
      const done = await askBatch(ctx, batch, panels, byPanel, gallery, leaning)
      asked += done.asked
      changed += done.changed
      for (const id of done.changedPanels) changedPanels.add(id)
      regroup ||= done.changed > 0
    } catch (err) {
      ctx.signal.throwIfAborted()
      log.warn(
        `[faceCheck] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${batch.length} faces left as castId named them: ${(err as Error).message}`,
      )
    }
  }
  // An untagged face is unnamed again, so it belongs in a group a person or castResolve can name.
  if (regroup)
    groupChapterFaces(
      ctx.seriesSlug,
      ctx.chapterId,
      ctx.chapterNumber,
      panels.map((p) => p.id),
    )
  log.info(`[faceCheck] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${asked} faces asked, ${changed} changed`)
  return { asked, changed, changedPanels: [...changedPanels] }
}

/**
 * C3: faceChecks the disputes of vision's answers, with the same evidence as C2. Returns the DB ids of the panels
 * whose face was retagged or untagged, which the vision stage re-asks. Only the faces castId named as drawn qualify.
 */
export async function reconcileDisputes(ctx: StageRunContext, disputes: { panel: number; tag: string }[]): Promise<number[]> {
  const panels = panelsRepo.listPanelsByChapter(ctx.chapterId)
  const faces = [...panelFacesRepo.listByPanelIds(panels.map((p) => p.id)).values()].flat()
  const only = disputedFaces(disputes, panels, faces).slice(0, FACE_CHECK.perChapter)
  if (only.length === 0) return []
  return (await faceCheckChapter(ctx, only)).changedPanels
}

async function askBatch(
  ctx: StageRunContext,
  batch: PanelFace[],
  panels: Panel[],
  byPanel: Map<number, PanelFace[]>,
  gallery: NonNullable<ReturnType<typeof loadRankingGallery>>,
  leaning: Set<number>,
): Promise<{ asked: number; changed: number; changedPanels: number[] }> {
  // Candidates per face, only members that have a gallery face to show.
  const sheets = new Map<string, { rows: string[][]; names: string[] }>()
  const asked: (Asked & { sheet: string })[] = []
  for (const face of batch) {
    const q = centreVector(fromBlob(face.embedding as Buffer), gallery.mean)
    const shown = rankMembers(q, gallery.entries, gallery.pool).filter(
      (name) => referenceFiles(ctx.seriesSlug, name, gallery.mean, leaning).length > 0,
    )
    const candidates = candidatesFor(shown, face.name, FACE_CHECK.candidates)
    const key = candidates.join('|')
    if (!sheets.has(key))
      sheets.set(key, { names: candidates, rows: candidates.map((n) => referenceFiles(ctx.seriesSlug, n, gallery.mean, leaning)) })
    asked.push({ id: face.id, current: face.name, candidates, sheet: key })
  }
  // A candidate with no gallery face (the current name can be one) has an empty row: it cannot be judged, so never offered.
  const usable = asked.filter(
    (a) => a.candidates.length >= 2 && a.candidates.every((c) => sheets.get(a.sheet)!.rows[a.candidates.indexOf(c)].length > 0),
  )
  if (usable.length === 0) return { asked: 0, changed: 0, changedPanels: [] }

  // Boxed panels, with the neighbours each one needs, in reading order and each sent once.
  const boxed = new Set(usable.map((a) => faceById(byPanel, a.id).panelId))
  const index = new Map(panels.map((p, i) => [p.id, i]))
  const shownPanels = new Set<number>()
  for (const id of boxed) for (const j of [-1, 0, 1]) shownPanels.add(panels[(index.get(id) ?? 0) + j]?.id ?? -1)
  shownPanels.delete(-1)

  const parts: ContentPart[] = [
    {
      type: 'text',
      text: `Chapter ${ctx.chapterNumber}. ${usable.length} faces to check. First the panels, in reading order; a boxed number marks a face to check.`,
    },
  ]
  for (const panel of panels.filter((p) => shownPanels.has(p.id))) {
    const file = await panelCropCachedFile(panel)
    const mine = usable.flatMap((a, i) =>
      faceById(byPanel, a.id).panelId === panel.id ? [{ ...faceById(byPanel, a.id), name: String(i + 1) }] : [],
    )
    const image = file && (await encodePanelImage(file, FACE_CHECK.panelPx, panelFacesToTags(panel, mine)))
    if (!image) continue
    parts.push(
      {
        type: 'text',
        text: `--- Panel ${panel.panelIndex + 1}${boxed.has(panel.id) ? ` (faces ${mine.map((f) => f.name).join(', ')})` : ' (context)'} ---`,
      },
      { type: 'image_url', image_url: { url: image.dataUrl } },
    )
  }
  let n = 0
  for (const [key, sheet] of sheets) {
    if (!usable.some((a) => a.sheet === key)) continue
    n++
    parts.push(
      { type: 'text', text: `--- Reference sheet ${n}: ${sheet.names.map((name, i) => `${'ABC'[i]} = ${name}`).join(', ')} ---` },
      { type: 'image_url', image_url: { url: await referenceSheet(sheet.rows) } },
    )
  }
  const order = [...sheets.keys()].filter((key) => usable.some((a) => a.sheet === key))
  parts.push({
    type: 'text',
    text: usable.map((a, i) => `Face ${i + 1}: choose from reference sheet ${order.indexOf(a.sheet) + 1}.`).join('\n'),
  })

  const result = await withUsageScope({ seriesSlug: ctx.seriesSlug, chapterNumber: ctx.chapterNumber, stage: 'faceCheck' }, () =>
    new LLMService({ slot: 'vision', label: 'faceCheck', signal: ctx.signal }).generateParsedWithContent(parts, FaceCheckSchema, {
      system: SYSTEM,
    }),
  )

  let changed = 0
  const changedPanels: number[] = []
  for (const action of actionsFrom(usable, result.answers)) {
    // A person may have named the face while the model was answering: their word stands.
    const now = panelFacesRepo.getById(action.id)
    if (!now || now.name !== usable.find((a) => a.id === action.id)!.current) continue
    const reason = action.reason.slice(0, 300)
    if (action.kind === 'retag') panelFacesRepo.setCheck(action.id, { verdict: 'retagged', reason, name: action.name })
    else if (action.kind === 'new') panelFacesRepo.setCheck(action.id, { verdict: 'new', reason, name: null })
    else panelFacesRepo.setCheck(action.id, { verdict: action.kind === 'right' ? 'right' : 'unsure', reason })
    if (action.kind === 'retag' || action.kind === 'new') {
      changed++
      changedPanels.push(now.panelId)
    }
  }
  return { asked: usable.length, changed, changedPanels }
}

function faceById(byPanel: Map<number, PanelFace[]>, id: number): PanelFace {
  for (const rows of byPanel.values()) for (const f of rows) if (f.id === id) return f
  throw new Error(`face ${id} not in this chapter`)
}

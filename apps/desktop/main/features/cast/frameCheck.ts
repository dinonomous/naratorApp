import sharp from 'sharp'
import { z } from 'zod'
import log from '~/core/logger'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { openChapter } from '~/shared/media/panelImage'
import { rawInput, type RawImage } from '~/shared/media/rawImage'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import type { Panel } from '~/shared/db/schema'
import type { StageRunContext } from '~/pipeline/types'
import { castConfig } from '~/core/config'
import { FRAME_CHECK } from './frameCheck.config'
import { frameAction, FRAME_CHOICES, needsFrameCheck } from './frameCheckPlan'
import { frame, toGray, type FrameDebug, type Frame } from './framing'

/**
 * Plan 37 B2: a model PICKS a video frame, it never draws one. For a panel whose auto frame is a coin toss (frameCheckPlan
 * `needsFrameCheck`), one `frameCheck` request on the vision slot (an agent scope sends it to the MCP queue) shows the
 * panel with the rule's candidates A, B, C outlined and answers A, B, C, D (the whole panel) or none. Run by the castId
 * handler in pipeline/run.ts after faceCheck, and only while the series job's policy says `frameCheck: true`.
 *
 * It writes `auto_trim_bbox` (and `frame_check`, its answer) and never a hand `trim_bbox`. `none` changes nothing and is
 * left in `frame_check` for the job report. The candidates are the RULE's (features/cast/framing.ts): where the frame
 * model (features/chunking/frame.ts) had drawn a different frame, a choice replaces it.
 */

export const FrameCheckSchema = z.object({ choice: z.enum(FRAME_CHOICES), reason: z.string() })

const COLORS = ['#e6194b', '#0066ff', '#00a651'] as const
const COLOR_NAMES = ['red', 'blue', 'green'] as const

const SYSTEM =
  'You choose the video frame for one webtoon panel. The video shows only the framed part, 16:9 or close to it, one ' +
  'panel at a time with the narrator speaking over it. Candidate frames A, B and C are outlined on the panel in different ' +
  'colours; D is the whole panel. Choose the one that shows what the panel is about (the speaking or acting characters, ' +
  'the key object) without cutting through a face or a speech bubble. Answer "none" only when no option works, so a person ' +
  'can look. One short reason.'

/** The panel with each candidate outlined and lettered, as a JPEG data URL. */
async function candidateImage(raw: RawImage, frames: Frame[]): Promise<string> {
  const s = Math.min(1, FRAME_CHECK.panelPx / raw.width)
  const w = Math.round(raw.width * s)
  const h = Math.round(raw.height * s)
  const t = Math.max(3, Math.round(w / 200))
  const svg = frames
    .map(([x1, y1, x2, y2], i) => {
      const [a, b] = [x1 * s, y1 * s]
      return (
        `<rect x="${a}" y="${b}" width="${(x2 - x1) * s}" height="${(y2 - y1) * s}" fill="none" stroke="${COLORS[i]}" stroke-width="${t}"/>` +
        `<rect x="${a}" y="${b}" width="${t * 7}" height="${t * 7}" fill="${COLORS[i]}"/>` +
        `<text x="${a + t * 3.5}" y="${b + t * 5.6}" font-size="${t * 6}" font-family="sans-serif" font-weight="bold" text-anchor="middle" fill="#fff">${'ABC'[i]}</text>`
      )
    })
    .join('')
  const jpeg = await sharp(raw.data, rawInput(raw))
    .resize(w, h)
    .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${svg}</svg>`) }])
    .jpeg({ quality: 85 })
    .toBuffer()
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`
}

/**
 * Asks about this chapter's undecided frames and applies the answers. Never throws except for a Stop: castId does not fail
 * the pipeline, and a model that cannot answer leaves every frame as it was.
 */
export async function frameCheckChapter(ctx: StageRunContext): Promise<{ asked: number; changed: number; flagged: number }> {
  const chapter = await openChapter(ctx.chapterId, ctx.signal)
  if (!chapter) return { asked: 0, changed: 0, flagged: 0 }
  const ids = chapter.panels.map((p) => p.id)
  const faces = panelFacesRepo.listByPanelIds(ids)
  const bubbles = panelBubblesRepo.listByPanelIds(ids)
  let asked = 0
  let changed = 0
  let flagged = 0
  try {
    for (const panel of chapter.panels) {
      if (asked >= FRAME_CHECK.perChapter) break
      ctx.signal.throwIfAborted()
      // castId has framed it, a person has not, the answer is not already on record, and it is a clip at all.
      if (panel.bubblesModel == null || panel.trimBbox != null || panel.frameCheck != null || panel.textOnly) continue
      try {
        const image = await chapter.crop(panel)
        if (!image) continue
        const faceBoxes = faces.get(panel.id) ?? []
        const bubbleBoxes = (bubbles.get(panel.id) ?? []).filter((b) => b.kind === 'bubble')
        const debug: FrameDebug = { collect: { n: FRAME_CHECK.candidates, distinct: FRAME_CHECK.distinct } }
        frame(
          { width: image.width, height: image.height, gray: toGray(image), faces: faceBoxes, bubbles: bubbleBoxes },
          { ...castConfig.framing, minFacePx: castConfig.minFacePx },
          debug,
        )
        const candidates = debug.candidates ?? []
        if (!needsFrameCheck(candidates, { faces: faceBoxes, bubbles: bubbleBoxes }, FRAME_CHECK)) continue
        asked++
        const frames = candidates.map((c) => c.frame)
        const parts: ContentPart[] = [
          {
            type: 'text',
            text:
              `Chapter ${ctx.chapterNumber}, panel ${panel.panelIndex}. ` +
              frames.map((_, i) => `${'ABC'[i]} = the ${COLOR_NAMES[i]} frame`).join(', ') +
              ', D = the whole panel.',
          },
          { type: 'image_url', image_url: { url: await candidateImage(image, frames) } },
        ]
        const result = await withUsageScope({ seriesSlug: ctx.seriesSlug, chapterNumber: ctx.chapterNumber, stage: 'frameCheck' }, () =>
          new LLMService({ slot: 'vision', label: 'frameCheck', signal: ctx.signal }).generateParsedWithContent(parts, FrameCheckSchema, {
            system: SYSTEM,
          }),
        )
        const action = frameAction(result.choice, frames, image)
        if (!applyAnswer(panel, result, action)) continue
        if (action.kind === 'apply') changed++
        else if (action.kind === 'flag') flagged++
      } catch (err) {
        ctx.signal.throwIfAborted()
        log.warn(`[frameCheck] ${ctx.seriesSlug} #${ctx.chapterNumber} panel ${panel.panelIndex} left as framed: ${(err as Error).message}`)
      }
    }
  } finally {
    chapter.close()
  }
  log.info(`[frameCheck] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${asked} asked, ${changed} reframed, ${flagged} flagged`)
  return { asked, changed, flagged }
}

/** Writes the answer unless the panel changed while the model was answering (a hand trim, a moved box, a new frame). */
function applyAnswer(before: Panel, answer: { choice: string; reason: string }, action: ReturnType<typeof frameAction>): boolean {
  const now = panelsRepo.getPanel(before.id)
  const same =
    now?.bboxX1 === before.bboxX1 && now?.bboxY1 === before.bboxY1 && now?.bboxX2 === before.bboxX2 && now?.bboxY2 === before.bboxY2
  if (!now || !same || now.trimBbox != null || now.autoTrimBbox !== before.autoTrimBbox) return false
  if (action.kind === 'apply') panelsRepo.updatePanelAutoTrimBbox(now.id, JSON.stringify(action.frame))
  panelsRepo.updatePanelFrameCheck(now.id, JSON.stringify({ choice: answer.choice, reason: answer.reason.slice(0, 300) }))
  return true
}

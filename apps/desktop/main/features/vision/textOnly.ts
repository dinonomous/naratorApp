import { getCleaningPool, runGpuInference } from '~/ml/workerPool'
import { joinLines, type OcrLine } from '~/ml/ocrDecode'
import { panelCropRaw } from '~/shared/media/panelImage'
import { isTextOnlyPanel } from '~/shared/media/textOnlyPanel'
import { animationsForPanel } from '~/shared/media/panelAnimation'
import { listChapterAnimations } from '~/shared/db/repository/chapterImages'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import type { Panel } from '~/shared/db/schema'
import type { VisionFacts } from './graph'

/**
 * Panels that are only lettering (a lone bubble, a caption card) are read here by the local OCR
 * pair instead of being sent to the vision model. Everything that goes wrong falls back to the
 * vision model: a missing OCR model, a font the recognizer is unsure of, an unreadable crop.
 */

/**
 * Every line must be at least this sure. A brush or display font scores low and goes to the vision model.
 * On a real chapter's 23 text-only panels, lines read correctly scored 0.95+, and all but one misread 0.92 or less.
 */
const MIN_LINE_CONFIDENCE = 0.9
/** A one- or two-character line the recognizer barely believes is a speck of art, not text: dropped, not a veto. */
const isSpeck = (l: OcrLine) => l.text.length <= 2 && l.confidence < 0.5

function facts(panel: Panel, text: string, spoken: boolean): VisionFacts {
  return {
    panelDbId: panel.id,
    panelId: panel.panelIndex,
    scene: spoken
      ? 'Text-only panel: a lone speech bubble on an empty background, no one drawn.'
      : 'Text-only panel: lettering alone, no one drawn.',
    continuity: spoken ? 'The speaker is not drawn; the line most likely belongs to whoever is speaking in the neighbouring panels.' : '',
    environment: '',
    characterDialogue: `${spoken ? 'Off-panel' : 'Caption'}: "${text.replace(/"/g, "'")}"`,
    isMeaningful: true,
    extractionFailed: false,
    skipReason: null,
  }
}

/** Splits a chapter's panels into those OCR has read (as vision facts) and those the vision model still gets. */
export async function readTextOnlyPanels(panels: Panel[], signal: AbortSignal): Promise<{ read: VisionFacts[]; rest: Panel[] }> {
  const ids = panels.map((p) => p.id)
  const faces = panelFacesRepo.listByPanelIds(ids)
  const bubbles = panelBubblesRepo.listByPanelIds(ids)
  const animations = panels.length ? listChapterAnimations(panels[0].chapterId) : []
  const read: VisionFacts[] = []
  const rest: Panel[] = []
  let broken = false

  for (const panel of panels) {
    signal.throwIfAborted()
    const boxes = bubbles.get(panel.id) ?? []
    let text = ''
    // castId's stored verdict; a chapter identified before that column existed is judged here instead.
    // An animated panel always goes to the vision model: OCR can't see what moves (plan 36).
    const candidate =
      !animationsForPanel(panel, animations).length && (panel.textOnly ?? (boxes.length > 0 && !faces.get(panel.id)?.length))
    if (!broken && candidate) {
      try {
        const image = await panelCropRaw(panel, { signal })
        if (image && (panel.textOnly ?? isTextOnlyPanel(image, 0, boxes))) {
          const lines = (await runGpuInference<OcrLine[]>(getCleaningPool(), { read: true, image }, signal)).filter((l) => !isSpeck(l))
          const sure = lines.length > 0 && lines.every((l) => l.confidence >= MIN_LINE_CONFIDENCE)
          if (sure) text = joinLines(lines, boxes)
          console.log(
            `[Vision Stage] Panel ${panel.panelIndex} is text only: ${sure ? `OCR read "${text}"` : 'OCR unsure, left to the vision model'}`,
          )
        }
      } catch (err) {
        signal.throwIfAborted()
        // The same failure would repeat for every panel (no model file, wrong dictionary): stop trying.
        broken = true
        console.warn(`[Vision Stage] Text-only OCR is unavailable, every panel goes to the vision model: ${(err as Error).message}`)
      }
    }
    if (/[A-Za-z0-9]{2}/.test(text))
      read.push(
        facts(
          panel,
          text,
          boxes.some((b) => b.kind === 'bubble'),
        ),
      )
    else rest.push(panel)
  }
  return { read, rest }
}

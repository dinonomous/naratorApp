import fs from 'fs'
import { config } from '~/core/config'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'

/**
 * Ported from `app/thumbnail/character_ref.py` — pick a reference panel and
 * describe the main character's appearance via Gemini vision, for injecting
 * a "character look" hint into the thumbnail prompt.
 */

export interface CharacterRefLike {
  name: string
  description?: string | null
  firstSeenChapter?: number | null
}

export interface ThumbnailPanelRef {
  panelId: number
  /** `null` when vision hasn't run for this panel — matches Python's `scene is not None`. */
  scene: string | null
  characterDialogue: string
  isMeaningful: boolean
  extractionFailed: boolean
}

const APPEARANCE_PROMPT =
  'Describe the visual appearance of the main character in this manga/webtoon panel. ' +
  'Cover: face shape, eye style, hair color and style, clothing/outfit, skin tone, ' +
  'and the overall line-art style. Be concrete and specific. ' +
  'Do NOT mention plot, dialogue, or story context. ' +
  'Keep the description under 400 characters.'

function sortedByFirstSeen(characters: CharacterRefLike[]): CharacterRefLike[] {
  return [...characters].sort((a, b) => {
    const ca = a.firstSeenChapter ?? 0
    const cb = b.firstSeenChapter ?? 0
    if (ca !== cb) return ca - cb
    return (a.name || '').localeCompare(b.name || '')
  })
}

function mainCharacterName(characters: CharacterRefLike[]): string | null {
  if (characters.length === 0) return null
  const name = (sortedByFirstSeen(characters)[0].name || '').trim()
  return name ? name.toLowerCase() : null
}

/**
 * Returns the id of the best reference panel, or null. Python picked among
 * panels whose crop file existed; crops are cut live now, so every panel is
 * equally available and the caller crops just the one this returns.
 */
export function pickReferencePanel(
  panels: ThumbnailPanelRef[],
  characters: CharacterRefLike[] = [],
): number | null {
  if (panels.length === 0) return null

  const mcName = mainCharacterName(characters)
  const visioned = panels.filter((p) => p.scene !== null)

  if (mcName) {
    for (const p of visioned) {
      const dialogue = (p.characterDialogue || '').toLowerCase()
      const scene = (p.scene || '').toLowerCase()
      if (dialogue.includes(mcName) || scene.includes(mcName)) return p.panelId
    }
  }

  for (const p of visioned) {
    if (p.extractionFailed || !p.isMeaningful) continue
    return p.panelId
  }

  return panels[0].panelId
}

/** Returns a compact visual description of the character in `imagePath`. */
export async function describeCharacterAppearance(
  imagePath: string,
  characters: CharacterRefLike[] = [],
  signal?: AbortSignal,
): Promise<string> {
  if (!imagePath || !fs.existsSync(imagePath)) return ''

  let prompt = APPEARANCE_PROMPT
  if (characters.length > 0) {
    const mc = sortedByFirstSeen(characters)[0]
    const display = (mc.name || '')
      .split(' ')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
      .join(' ')
    prompt = `The main character in this panel is '${display}'. ${APPEARANCE_PROMPT}`
    const desc = (mc.description || '').trim()
    if (desc) prompt += ` Known visual hint: ${desc}.`
  }

  try {
    const encoded = await encodePanelImage(imagePath)
    if (!encoded?.dataUrl) return ''

    const llm = new LLMService({ model: config.geminiVisionModel, signal, label: 'characterRef' })
    const contentParts: ContentPart[] = [
      { type: 'text', text: prompt },
      { type: 'image_url', image_url: { url: encoded.dataUrl } },
    ]
    const raw = await llm.generateWithContent(contentParts)
    if (!raw) return ''

    let text = raw.trim()
    if (text.length > 450) text = text.slice(0, 447).trimEnd() + '...'
    return text
  } catch (err) {
    console.warn(`[thumbnail] Character appearance description failed (skipping): ${err}`)
    return ''
  }
}

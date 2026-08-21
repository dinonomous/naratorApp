import fs from 'fs'
import { config } from '~/core/config'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import {
  CAST_ENROLL_SYSTEM,
  CAST_REFRESH_SYSTEM,
  CastEnrollSchema,
  CastRefreshSchema,
  type CastEnrollOut,
} from './prompts'

/**
 * The two model calls behind the cast registry. Byte/DB work lives in
 * `pipeline/castRegistry.ts`; this file only talks to Gemini, same split as
 * characterRef.ts.
 */

/** `characters.description` is one column, so the two halves are labelled inline. */
export function formatCharacterDescription(appearance: string, role: string): string {
  const parts: string[] = []
  const a = appearance.trim()
  const r = role.trim()
  if (a) parts.push(`Appearance: ${a}`)
  if (r) parts.push(`Role: ${r}`)
  return parts.join(' | ')
}

/**
 * Shows the model every candidate panel at once and asks it to pick the best
 * reference face among them, box it, and describe the design — or answer
 * `found: false` if none of them show the character clearly.
 *
 * One call with N images rather than N calls: the narrator picks these
 * candidates from written panel facts and has never seen the art, so some are
 * wrong. Comparing them side by side is what catches that; asking about each
 * one in isolation just makes the first plausible-looking face win.
 *
 * `panel_index` in the result indexes `imagePaths`. Never throws (except on
 * cancel) — a failed enrollment means the narrator flags them again later.
 */
export async function enrollCharacterFromPanels(
  imagePaths: string[],
  name: string,
  narratorNote: string,
  signal?: AbortSignal,
): Promise<{ enroll: CastEnrollOut; chosenPath: string } | null> {
  try {
    // Encode first, then prompt: a path that fails to encode must not be
    // announced to the model, or every later panel's index shifts by one and
    // the head box gets applied to the wrong panel's coordinates.
    const sent: string[] = []
    const images: ContentPart[] = []
    for (const path of imagePaths) {
      if (!path || !fs.existsSync(path)) continue
      const encoded = await encodePanelImage(path, config.panelMaxPx)
      if (!encoded?.dataUrl) continue
      sent.push(path)
      images.push({ type: 'image_url', image_url: { url: encoded.dataUrl } })
    }
    if (sent.length === 0) return null

    const note = narratorNote.trim()
    const prompt =
      `${CAST_ENROLL_SYSTEM}\n\nThe narrator identified this character as "${name}".` +
      (note ? `\nNarrator's note about them: ${note}` : '') +
      `\n\n${sent.length} candidate panel image(s) follow, in order. panel_index 0 is the first.`

    const llm = new LLMService({ model: config.geminiVisionModel, signal, label: 'castEnroll' })
    const enroll = await llm.generateParsedWithContent(
      [{ type: 'text', text: prompt }, ...images],
      CastEnrollSchema,
    )

    const idx = enroll.panel_index ?? 0
    const chosenPath = sent[idx]
    if (!chosenPath) {
      console.warn(`[castEnroll] "${name}": panel_index ${idx} out of range (${sent.length} sent)`)
      return null
    }
    return { enroll, chosenPath }
  } catch (err) {
    if (err instanceof Error && err.message === 'cancelled') throw err
    console.warn(`[castEnroll] Enrollment failed for "${name}" (skipping): ${err}`)
    return null
  }
}

/**
 * End-of-chapter pass: rewrites the Role half of registry entries the chapter
 * revealed something durable about. Returns [] on any failure — a stale role
 * line is not worth failing the chapter over.
 */
export async function refreshCharacterDescriptions(
  llm: LLMService,
  entries: { name: string; description: string }[],
  narrationLines: string[],
): Promise<{ name: string; description: string }[]> {
  if (entries.length === 0 || narrationLines.length === 0) return []

  const registry = entries
    .map((e) => `- ${e.name}: ${e.description.trim() || '(no description yet)'}`)
    .join('\n')
  const narration = narrationLines.map((l) => `- ${l}`).join('\n')
  const prompt = `${CAST_REFRESH_SYSTEM}\n\n## Registry\n${registry}\n\n## This chapter's narration\n${narration}`

  try {
    const result = await llm.generateParsed(prompt, CastRefreshSchema)
    const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e]))
    // Drop hallucinated names and no-op rewrites before they reach the db.
    const out: { name: string; description: string }[] = []
    for (const u of result.updates ?? []) {
      const name = (u.name || '').trim()
      const description = (u.description ?? '').trim()
      const known = byName.get(name.toLowerCase())
      if (!known || !description || description === known.description.trim()) continue
      out.push({ name, description })
    }
    return out
  } catch (err) {
    if (err instanceof Error && err.message === 'cancelled') throw err
    console.warn(`[castEnroll] Description refresh failed (skipping): ${err}`)
    return []
  }
}

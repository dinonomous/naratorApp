import fs from 'fs'
import sharp from 'sharp'
import { config } from '~/core/config'
import { encodePanelImage } from '~/shared/llm/imageEncoding'
import { LLMService, type ContentPart } from '~/shared/llm/llmService'
import {
  CAST_ENROLL_SYSTEM,
  CAST_NAME_SYSTEM,
  CAST_REFRESH_SYSTEM,
  CAST_VERIFY_SYSTEM,
  CastEnrollSchema,
  CastNameSchema,
  CastRefreshSchema,
  CastVerifySchema,
  isDescriptor,
  type CastEnrollOut,
} from './prompts'

/**
 * The two model calls behind the cast registry. Byte/DB work lives in
 * `pipeline/castRegistry.ts`; this file only talks to Gemini.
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

/** In-memory crop -> data URL, same re-encode as `encodeCharacterFaceAsset` but for a Buffer. */
async function bufferToDataUrl(buf: Buffer): Promise<string> {
  const jpeg = await sharp(buf).jpeg({ quality: 85 }).toBuffer()
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`
}

/**
 * Detector-first naming (see CAST_NAME_SYSTEM): the face is already real —
 * castId detected it and the CLIP matcher couldn't confidently place it —
 * this only asks who it is, grounded in the batch's own finished narration.
 * Returns `null` on failure or an unnamed answer, never throws except on cancel.
 */
export async function nameFaceFromNarration(
  faceCrop: Buffer,
  input: {
    /** Narration for the panels THIS face appears in, not the whole batch. */
    narration: string
    /** Registry entries with descriptions, so "matches none of these" is answerable. */
    registry: { name: string; description: string }[]
    /**
     * Names already confidently placed on OTHER faces in the same panels. A
     * hard exclusion: those faces are different people standing beside this
     * one, so this face cannot be any of them. The strongest signal available
     * here and the one the batch-blob version threw away.
     */
    coPresent: string[]
  },
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const dataUrl = await bufferToDataUrl(faceCrop)
    const registryBlock =
      input.registry.length > 0
        ? input.registry
            .map((r) => `- ${r.name}${r.description.trim() ? `: ${r.description.trim()}` : ''}`)
            .join('\n')
        : '(none yet)'
    const coPresentBlock =
      input.coPresent.length > 0
        ? input.coPresent.join(', ')
        : '(none — no other face in these panels was identified)'
    const prompt =
      `${CAST_NAME_SYSTEM}\n\n## Known characters\n${registryBlock}\n\n` +
      `## Already identified in these same panels — this face is NOT one of them\n${coPresentBlock}\n\n` +
      `## Narration for the panels this face appears in\n${input.narration}`

    const llm = new LLMService({ model: config.geminiVisionModel, signal, label: 'castName' })
    const result = await llm.generateParsedWithContent(
      [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: dataUrl } }],
      CastNameSchema,
    )
    const name = (result.name ?? '').trim()
    if (!name) return null
    if (isDescriptor(name)) {
      console.warn(`[castEnroll] Rejected descriptor answer "${name}" — not a proper name`)
      return null
    }
    if (input.coPresent.some((n) => n.trim().toLowerCase() === name.toLowerCase())) {
      console.warn(`[castEnroll] Rejected "${name}" — already on another face in the same panels`)
      return null
    }
    return name
  } catch (err) {
    if (err instanceof Error && err.message === 'cancelled') throw err
    console.warn(`[castEnroll] Face naming failed (skipping): ${err}`)
    return null
  }
}

/**
 * The are-you-sure tie-breaker for a CLIP match that scored close but under
 * the confident gap (see CAST_VERIFY_SYSTEM). One round only — the caller
 * must not loop this. Returns `null` (treat as "can't confirm") on failure,
 * timeout, an uncertain answer, or cancellation-adjacent errors other than
 * an actual cancel.
 */
export async function verifySameCharacter(
  referenceImagePaths: string[],
  newCrop: Buffer,
  name: string,
  description: string,
  signal?: AbortSignal,
): Promise<boolean | null> {
  try {
    const refs: ContentPart[] = []
    for (const path of referenceImagePaths) {
      if (!path || !fs.existsSync(path)) continue
      const encoded = await encodePanelImage(path, config.panelMaxPx)
      if (encoded?.dataUrl) refs.push({ type: 'image_url', image_url: { url: encoded.dataUrl } })
    }
    if (refs.length === 0) return null

    const newDataUrl = await bufferToDataUrl(newCrop)
    const prompt =
      `${CAST_VERIFY_SYSTEM}\n\nCandidate name: ${name}\nStored description: ${description || '(none)'}\n\n` +
      `${refs.length} existing reference image(s) follow, then the new crop to judge.`

    const llm = new LLMService({ model: config.geminiVisionModel, signal, label: 'castVerify' })
    const result = await llm.generateParsedWithContent(
      [
        { type: 'text', text: prompt },
        ...refs,
        { type: 'image_url', image_url: { url: newDataUrl } },
      ],
      CastVerifySchema,
    )
    if (result.uncertain) return null
    return result.same ?? false
  } catch (err) {
    if (err instanceof Error && err.message === 'cancelled') throw err
    console.warn(`[castEnroll] Same-character verification failed (skipping): ${err}`)
    return null
  }
}

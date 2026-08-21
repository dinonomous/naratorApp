import { createHash } from 'crypto'
import { z } from 'zod'
import { THUMBNAIL_STYLES, compositionAddon, type ThumbnailStyle } from './thumbnailStyles'

/**
 * Ported from `app/thumbnail/prompt_builder.py` — pure context/prompt
 * building. LLM calls and DB reads live in `main/pipeline/stages/thumbnail.ts`,
 * matching how `panelVision.ts`/`narration.ts` separate pure prompt-string
 * building from the pipeline files that actually call the LLM.
 */

export interface ThumbnailPanelFacts {
  panelIndex: number
  /** `null` when vision hasn't run for this panel yet — matches Python's `scene is not None` check. */
  scene: string | null
  environment: string
  characterDialogue: string
  emotion: string
}

export interface SeriesLike {
  title?: string | null
  genre?: string | null
  userHints?: string | null
}

export interface CharacterLike {
  name: string
  description?: string | null
}

export function truncate(s: string, maxLen: number): string {
  const t = (s || '').trim()
  if (t.length <= maxLen) return t
  return t.slice(0, maxLen - 3).trimEnd() + '...'
}

function seriesLines(series: SeriesLike | undefined, characters: CharacterLike[]): string[] {
  const lines: string[] = []
  if (series) {
    const title = (series.title || '').trim()
    if (title) lines.push(`Series title: ${title}`)
    const hints = (series.userHints || '').trim()
    if (hints) lines.push(`Creator hints: ${truncate(hints, 400)}`)
    const genre = (series.genre || '').trim()
    if (genre) lines.push(`Genre: ${genre}`)
  }
  for (const c of characters.slice(0, 20)) {
    const display = (c.name || '')
      .split(' ')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
      .join(' ')
    if (!display) continue
    let bit = `- ${display}`
    const desc = (c.description || '').trim()
    if (desc) bit += `: ${truncate(desc, 120)}`
    lines.push(bit)
  }
  return lines
}

function samplePanelFacts(panels: ThumbnailPanelFacts[], k: number): string[] {
  const out: string[] = []
  for (const p of panels.slice(0, k)) {
    const scene = (p.scene || '').trim()
    const env = (p.environment || '').trim()
    if (!scene && !env) continue
    let chunk = `Panel ${p.panelIndex}:`
    if (scene) chunk += ` ${truncate(scene, 220)}`
    if (env) chunk += ` Mood: ${truncate(env, 120)}`
    out.push(chunk)
  }
  return out
}

function emotionHistogram(panels: ThumbnailPanelFacts[]): string {
  const counts: Record<string, number> = {}
  for (const p of panels) {
    const em = (p.emotion || 'neutral').toLowerCase()
    counts[em] = (counts[em] || 0) + 1
  }
  const entries = Object.entries(counts)
  if (entries.length === 0) return ''
  const parts = entries
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k, v]) => `${k}: ${v}`)
  return 'Narration emotion mix (chapter): ' + parts.join(', ')
}

export interface ThumbnailContext {
  contextText: string
  seriesSlug: string
  chapter: number
}

const TOP_PANEL_FACTS_DEFAULT = 12

/** Pure context assembly — ported from `build_context_from_raw`. */
export function buildContextFromRaw(
  seriesSlug: string,
  chapter: number,
  panels: ThumbnailPanelFacts[],
  series: SeriesLike | undefined,
  characters: CharacterLike[],
  rollingSummary: string,
  topPanelFacts: number = TOP_PANEL_FACTS_DEFAULT,
): ThumbnailContext {
  const lines = [`Manga slug: ${seriesSlug}`, `Last processed chapter: ${chapter}`]
  lines.push(...seriesLines(series, characters))

  const rs = truncate((rollingSummary || '').trim(), 1200)
  if (rs) {
    lines.push('Rolling story summary (multi-chapter):')
    lines.push(rs)
  }

  lines.push('Visual grounding from latest chapter (panel facts, excerpt):')
  lines.push(...samplePanelFacts(panels, topPanelFacts))

  const eh = emotionHistogram(panels)
  if (eh) lines.push(eh)

  return { contextText: lines.join('\n'), seriesSlug, chapter }
}

export const VisualPromptOutputV2Schema = z.object({
  style: z.enum([...THUMBNAIL_STYLES]),
  visual_prompt: z.string(),
  negative_hints: z.string().default(''),
  // `z.record()` here previously produced a Gemini 400 ("Unknown name
  // 'propertyNames'") — Gemini's structured-output JSON-schema translator
  // doesn't support the `propertyNames` keyword zod v4 emits for
  // open-ended records. Modeled as a fixed-shape object instead: this also
  // matches the actual key vocabulary the prompt describes exactly
  // (before_after/vs_clash use left/right; every other style uses main/sub),
  // so it isn't a fidelity loss, just a more precise schema.
  overlay_copy: z
    .object({
      left: z.string().optional(),
      right: z.string().optional(),
      main: z.string().optional(),
      sub: z.string().optional(),
    })
    .default({}),
  style_reason: z.string().default(''),
})

export type VisualPromptOutputV2 = z.infer<typeof VisualPromptOutputV2Schema>
export type OverlayCopy = { left?: string; right?: string; main?: string; sub?: string }

function titleCase(s: string): string {
  return s
    .split(' ')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(' ')
}

const STYLE_LIST_BLOCK = THUMBNAIL_STYLES.map((s) => `  - ${s}: ${titleCase(s.replace(/_/g, ' '))}`).join('\n')

export const COMPOSE_INSTRUCTIONS_V2 = `You write ONE image-generation prompt for a YouTube-style recap thumbnail for a webtoon/manhwa series.

The goal is a thumbnail that forcefully grabs attention in a crowded feed — the way the highest-view
channels in this niche do it — while still clearly being THIS series: same faces, same line-art style,
recognizable at a glance. A thumbnail that could belong to any random show is a failure even if it's
eye-catching.

Step 1 — Pick the best style for THIS chapter's actual genre and events from:
${STYLE_LIST_BLOCK}

Match the style to what actually happens in the chapter, not to whichever style sounds coolest.
Battle/power styles (power_reveal, vs_clash, army_reveal, level_up, death_fake_out) belong to chapters
with real physical stakes. For romance, drama, domestic, or slice-of-life chapters — reach for
romantic_tension or caught_off_guard when the chapter actually has interpersonal or romantic charge.
Forcing a fight pose onto a chapter with no fight is exactly the kind of mismatch to avoid.

romantic_tension and caught_off_guard are for two CONSENTING ADULT leads only. Never apply either style
to a child character, or to a parent/child or guardian/ward relationship in the cast list above — if
this chapter's charge doesn't involve two adults, pick a different style.

Step 2 — Write a single striking visual_prompt that follows that style's framing. Focus on mood,
lighting, composition, and recognizable character roles. Reuse the character look / line-art
description already given in context so the leads are instantly recognizable as themselves, not
generic stock art. Do NOT quote dialogue or include readable text/logos/UI inside the image.

Step 3 — Propose short overlay_copy labels (1-3 words, ALL CAPS, punchy) suitable for the chosen
style — this is the bold clickbait text that gets composited on top of the image afterward, so it
should read like a hook on its own ("SHE KNEW", "NOT HIS SON", "CAUGHT"), not a caption describing
the picture. Empty dict is valid but a label is strongly preferred when the chapter has one clear hook.

Hard limits (never cross these regardless of style):
- No exposed nudity, no sexual acts, nothing explicit. Tempting means anticipation and tension, not content.
- No characters who read as minors in any romantic or suggestive framing.

Rules:
- visual_prompt: under 600 characters.
- negative_hints: under 200 characters.
- style_reason: one sentence, for debug only.

Return JSON matching the schema.`

const HARD_SAFETY_NEGATIVE =
  'exposed nudity, exposed genitals, exposed breasts, sexual acts, explicit content, ' +
  'minors or child-like characters in romantic or suggestive poses'

/** Stable hash of inputs; an unchanged fingerprint skips the LLM + image regen. */
export function contentFingerprint(opts: {
  contextText: string
  styleSuffix: string
  model: string
  seed: number
  width: number
  height: number
  appearance?: string
}): string {
  const payload = `${opts.model}|${opts.seed}|${opts.width}|${opts.height}|${opts.styleSuffix}|${opts.appearance ?? ''}|${opts.contextText}`
  return createHash('sha256').update(payload, 'utf-8').digest('hex')
}

export function stableSeedFromSlug(seriesSlug: string): number {
  const hash = createHash('sha256').update(seriesSlug, 'utf-8').digest('hex').slice(0, 8)
  return parseInt(hash, 16) % 2 ** 31
}

export interface FinalizePromptInput {
  visualPrompt: string
  negativeHints?: string
  style?: ThumbnailStyle
}

/**
 * Ported from `finalize_prompt`. The upstream image provider crashes on
 * overlong prompts (see `thumbnailConfig.maxUrlChars`) — the tail
 * (style suffix + safety/avoid clause) must never be the part that gets
 * truncated away, so budget for it first and only trim the variable, lower-
 * priority content (appearance, then addon, then body) to fit.
 */
export function finalizePrompt(
  visual: FinalizePromptInput | string,
  styleSuffix: string,
  appearance = '',
  maxChars: number | null = null,
): string {
  let body: string
  let neg: string
  let addon: string

  if (typeof visual === 'string') {
    body = visual.trim()
    neg = ''
    addon = ''
  } else {
    body = visual.visualPrompt.trim()
    neg = (visual.negativeHints || '').trim()
    addon = visual.style ? compositionAddon(visual.style) : ''
  }

  const negCombined = [neg, HARD_SAFETY_NEGATIVE].filter(Boolean).join(', ')
  const tail = `${styleSuffix}. Avoid: ${negCombined}`
  const appearanceChunk = appearance ? `Character look (reference): ${appearance}` : ''
  const variableParts = [body, addon, appearanceChunk].filter(Boolean)

  if (maxChars === null) {
    return [...variableParts, tail].join('. ')
  }

  let budget = Math.max(0, maxChars - tail.length - 2)
  const kept: string[] = []

  for (const text of [body, addon, appearanceChunk]) {
    if (!text || budget <= 0) continue
    const sepCost = kept.length > 0 ? 2 : 0
    const available = budget - sepCost
    if (available <= 0) continue
    if (text.length <= available) {
      kept.push(text)
      budget -= text.length + sepCost
    } else {
      const trimmed = text.slice(0, Math.max(0, available - 3)).trimEnd() + '...'
      kept.push(trimmed)
      budget = 0
    }
  }

  return [...kept, tail].join('. ')
}

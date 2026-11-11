/**
 * Name tags in narration (plan 18, in git history): the narrator writes `{#3|the scarred man}`
 * where a name would go, and this turns the stored template into the text everything downstream reads.
 *
 * Pure: its only import is shared/language, and tools/checks/nameTags.check.ts runs it under plain node.
 *
 * `#3` is a face group's chapter-local label (drawn on the face for vision); `n1` is one the narrator made
 * for someone with no tag. Spaces inside the braces are tolerated, because models add them.
 */
// Relative, not ~/: tools/checks run this under plain node.
import { DEFAULT_LANGUAGE, getLanguage, type LanguageSpec } from '../../shared/language'
import { endsSentence } from '../../shared/language/text'

const TAG_RE = /\{\s*(#\d+|n\d+)\s*(?:\|\s*([^{}]*?)\s*)?\}/g

/** Anything still in braces after rendering: a name the model put in braces, a malformed tag. */
const STRAY_BRACES_RE = /\{([^{}]*)\}/g

export interface TagMention {
  id: string
  /** Empty when the tag was written bare (`{#3}`). */
  description: string
}

export function parseTags(text: string): TagMention[] {
  return [...text.matchAll(TAG_RE)].map((m) => ({ id: m[1], description: (m[2] ?? '').trim() }))
}

/** Every tag across a chapter's templates, in first-use order, with the first description written for it. */
export function collectTags(templates: string[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const t of templates) {
    for (const { id, description } of parseTags(t)) {
      if (!out.get(id)) out.set(id, description)
    }
  }
  return out
}

export interface TagValue {
  /** The decided name; null/empty = no name, so the description is spoken instead. */
  name?: string | null
  /** The chapter-wide description, used when the mention itself was bare. */
  description?: string
}

/** True when `index` starts a sentence: start of text, or after a sentence end. */
function startsSentence(text: string, index: number, lang: LanguageSpec): boolean {
  const before = text.slice(0, index).replace(/["'“‘(\s]+$/, '')
  return before === '' || endsSentence(before, lang)
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/**
 * Template → spoken text. Each tag becomes its name, else its description; a description opening a sentence is
 * capitalised ("the scarred man" → "The scarred man"). A tag with neither renders as "someone" rather than as
 * a brace the TTS would read out. Stray braces are unwrapped last.
 */
export function renderTags(template: string, lookup: (id: string) => TagValue | undefined): string {
  let out = ''
  let last = 0
  const names = new Set<string>()
  for (const m of template.matchAll(TAG_RE)) {
    const index = m.index ?? 0
    out += template.slice(last, index)
    const value = lookup(m[1])
    const name = value?.name?.trim()
    const description = (m[2] ?? '').trim() || value?.description?.trim() || 'someone'
    const word = name || description
    if (name) names.add(name)
    out += !name && startsSentence(out, out.length, getLanguage(DEFAULT_LANGUAGE)) ? capitalise(word) : word
    last = index + m[0].length
  }
  out += template.slice(last)
  // The narrator sometimes writes the name beside its own tag ("{#1|the mage she sponsors}, Viankel, a…"), which
  // is right while the tag reads as a description and doubles the name once it is decided ("Viankel, Viankel").
  for (const name of names) {
    const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${n},?\\s+${n}(?![\\p{L}\\p{N}])`, 'gu'), name)
  }
  return out.replace(STRAY_BRACES_RE, '$1')
}

/** Vision writes an unnamed face as a bare `#3`; this renders those the way narration does (name, else description). */
export function renderBareTags(text: string, lookup: (id: string) => TagValue | undefined): string {
  return renderTags(text.replace(/#\d+/g, '{$&}'), lookup)
}

/** [start, end) of every `{…}` span, so a sentence splitter can refuse to cut inside one. */
export function braceSpans(text: string): [number, number][] {
  return [...text.matchAll(/\{[^{}]*\}/g)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length])
}

/** Chapter-local labels for a chapter's face groups: `#1`, `#2`… in group-id order. */
export function groupLabels(groupIds: number[]): Map<number, string> {
  return new Map([...groupIds].sort((a, b) => a - b).map((id, i) => [id, `#${i + 1}`]))
}

/** Wrap a tag's words in a line shown to a person (the name-question card), so the UI can pick them out. */
export const MARK_OPEN = '\u2039'
export const MARK_CLOSE = '\u203A'

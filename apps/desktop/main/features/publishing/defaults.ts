/**
 * Publishing defaults + templates (plan 38 follow-up). Pure data helpers:
 * series-level and per-kind defaults, with safe fallbacks when nothing is saved.
 * Every upload starts as a draft rendered from these; the user or an agent can
 * override any field per upload and optionally save it back as a default.
 */

export const PUBLISH_KINDS = ['default', 'chapter', 'range', 'recap', 'short'] as const
export type PublishKind = (typeof PUBLISH_KINDS)[number]
export type SourceKind = Exclude<PublishKind, 'default'>

export type Visibility = 'private' | 'unlisted' | 'public'

export interface PublishDefaults {
  titleTemplate: string | null
  descriptionTemplate: string | null
  tags: string[] | null
  categoryId: string | null
  visibility: Visibility | null
  madeForKids: boolean | null
  syntheticContent: boolean | null
  playlistIds: string[] | null
}

export const EMPTY_DEFAULTS: PublishDefaults = {
  titleTemplate: null,
  descriptionTemplate: null,
  tags: null,
  categoryId: null,
  visibility: null,
  madeForKids: null,
  syntheticContent: null,
  playlistIds: null,
}

/** Fallback templates per source kind; `{var}` placeholders are filled from the source. */
export const FALLBACK_TEMPLATES: Record<SourceKind, { title: string; description: string }> = {
  chapter: {
    title: '{series} — Chapter {chapter}{chapterTitleSuffix}',
    description: '{series} recap, Chapter {chapter}.\n\n{chapterTitle}\n\n{series}',
  },
  range: {
    title: '{series}: {rangeLabel}',
    description: '{series} recap, chapters {first}–{last}.\n\n{chapters}',
  },
  recap: {
    title: '{series}: Full Recap',
    description: '{series} full recap — every chapter in one video.',
  },
  short: {
    title: '{shortTitle}',
    description: '{postCopy}',
  },
}

export const DEFAULT_CATEGORY_ID = '24'

export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? '')
}

/** Per-field merge: kind-specific value, then the series `default` row, then null (fallback applies later). */
export function mergeDefaults(kindDefaults: PublishDefaults | null, generalDefaults: PublishDefaults | null): PublishDefaults {
  const pick = <K extends keyof PublishDefaults>(key: K): PublishDefaults[K] => {
    const a = kindDefaults?.[key]
    if (a !== null && a !== undefined) return a
    const b = generalDefaults?.[key]
    if (b !== null && b !== undefined) return b
    return null as PublishDefaults[K]
  }
  return {
    titleTemplate: pick('titleTemplate'),
    descriptionTemplate: pick('descriptionTemplate'),
    tags: pick('tags'),
    categoryId: pick('categoryId'),
    visibility: pick('visibility'),
    madeForKids: pick('madeForKids'),
    syntheticContent: pick('syntheticContent'),
    playlistIds: pick('playlistIds'),
  }
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function isVisibility(value: unknown): value is Visibility {
  return value === 'private' || value === 'unlisted' || value === 'public'
}

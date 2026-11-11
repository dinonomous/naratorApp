/**
 * A short's script and the one function that decides which of it is allowed (plan 32). Pure so
 * tools/checks/shortScript.check.ts runs it under plain node. `normalizeShortScript` returns what it kept AND
 * every reason it dropped or changed something: the generator logs those, the editor's save refuses on any.
 */
import { cleanLine } from '../video/introScript'
import { resolveEffect, type VideoEffect } from '../video/effects'
import { SHORTS } from './shorts.config'

export interface ShortShot {
  panelId: number
  /** Index of the sentence's word at which this shot starts; the aligner turns it into seconds. */
  atWord: number
  effect: VideoEffect
  flash?: boolean
}

export interface ShortSentence {
  /** Voiced as written; never contains the series name. */
  text: string
  /** Held silence before this sentence (s). */
  pauseBefore?: number
  /** The chosen music drop lands one beat before this sentence. */
  drop?: true
  /** Caption words drawn red. */
  red?: string[]
  shots: ShortShot[]
}

export interface ShortScript {
  version: 1
  /** Chapters the short draws on. */
  chapters: number[]
  sentences: ShortSentence[]
  cta: string
  postCopy: string
}

/** What the writer or the editor hands over: anything may be missing or wrong, normalize decides. */
export interface ShortScriptInput {
  chapters?: readonly number[]
  sentences?: readonly (Partial<Omit<ShortSentence, 'shots'>> & { shots?: readonly Partial<ShortShot>[] })[]
  cta?: string
  postCopy?: string
}

export interface ShortContext {
  panels: ReadonlyMap<number, { chapterNumber: number; textOnly: boolean }>
  seriesTitle: string
}

const words = (text: string) => text.split(/\s+/).filter(Boolean)
const edge = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu
const token = (word: string) => word.replace(edge, '').toLowerCase()

export const emptyShortScript = (): ShortScript => ({ version: 1, chapters: [], sentences: [], cta: SHORTS.defaultCta, postCopy: '' })

export function scriptWords(script: Pick<ShortScript, 'sentences'>): number {
  return script.sentences.reduce((sum, s) => sum + words(s.text).length, 0)
}

/** Spoken length: the sentences at the measured voicing rate, the held pauses, and the cta (~3 s). */
export function estimateSeconds(script: ShortScript): number {
  const pauses = script.sentences.reduce((n, s) => n + (s.pauseBefore ?? 0), 0)
  return (scriptWords(script) + words(script.cta).length) / SHORTS.wordsPerSecond + pauses
}

/** When the drop sentence starts, by the same estimate; null when no sentence is marked. */
export function estimateDropAt(script: ShortScript): number | null {
  let t = 0
  for (const s of script.sentences) {
    t += s.pauseBefore ?? 0
    if (s.drop) return t
    t += words(s.text).length / SHORTS.wordsPerSecond
  }
  return null
}

export function normalizeShortScript(input: ShortScriptInput, ctx: ShortContext): { script: ShortScript; problems: string[] } {
  const problems: string[] = []
  const chapters = [...new Set((input.chapters ?? []).filter((n) => Number.isInteger(n)))]
  const title = ctx.seriesTitle.trim().toLowerCase()
  const names = (text: string) =>
    title !== '' &&
    ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${title.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `)

  const sentences: ShortSentence[] = []
  for (const raw of input.sentences ?? []) {
    const text = cleanLine(typeof raw.text === 'string' ? raw.text : '')
    if (!text) {
      problems.push('a sentence with no text was left out')
      continue
    }
    if (names(text)) {
      problems.push(`"${text}" names the series; it was left out`)
      continue
    }
    const wordCount = words(text).length

    const kept: ShortShot[] = []
    for (const shot of raw.shots ?? []) {
      const panel = ctx.panels.get(Number(shot.panelId))
      if (!panel) problems.push(`"${text}": panel ${shot.panelId} is not in this series`)
      else if (!chapters.includes(panel.chapterNumber)) problems.push(`"${text}": panel ${shot.panelId} is outside the short's chapters`)
      else if (panel.textOnly) problems.push(`"${text}": panel ${shot.panelId} is text only`)
      else if (!Number.isInteger(shot.atWord) || shot.atWord! < 0 || shot.atWord! >= wordCount)
        problems.push(`"${text}": a shot starts at word ${shot.atWord}, outside the sentence`)
      else
        kept.push({
          panelId: Number(shot.panelId),
          atWord: shot.atWord!,
          effect: resolveEffect(shot.effect),
          ...(shot.flash ? { flash: true } : {}),
        })
    }
    kept.sort((a, b) => a.atWord - b.atWord)
    const shots = kept.filter((s, i) => {
      if (i > 0 && kept[i - 1].atWord === s.atWord) {
        problems.push(`"${text}": two shots start at word ${s.atWord}; the second was left out`)
        return false
      }
      return true
    })
    if (shots.length === 0) {
      problems.push(`"${text}" has no usable shot; it was left out`)
      continue
    }
    if (shots[0].atWord !== 0) {
      problems.push(`"${text}": the first shot moved from word ${shots[0].atWord} to word 0`)
      shots[0] = { ...shots[0], atWord: 0 }
    }

    const sentence: ShortSentence = { text, shots }
    const pause = Number(raw.pauseBefore)
    if (Number.isFinite(pause) && pause > 0) sentence.pauseBefore = Math.min(pause, SHORTS.pauseMaxSeconds)
    if (raw.drop) sentence.drop = true
    const present = new Set(words(text).map(token))
    const red = new Map<string, string>()
    for (const w of raw.red ?? []) if (typeof w === 'string' && present.has(token(w)) && token(w)) red.set(token(w), w.trim())
    if (red.size) sentence.red = [...red.values()]
    sentences.push(sentence)
  }

  const drops = sentences.filter((s) => s.drop)
  if (drops.length === 0) problems.push('needs one sentence marked as the drop')
  for (const extra of drops.slice(1)) {
    problems.push(`more than one drop; "${extra.text}" is no longer one`)
    delete extra.drop
  }

  let cta = cleanLine(input.cta ?? '')
  if (names(cta)) {
    problems.push('the call to action names the series; the default was used')
    cta = ''
  }
  const script: ShortScript = { version: 1, chapters, sentences, cta: cta || SHORTS.defaultCta, postCopy: (input.postCopy ?? '').trim() }

  const flashes = sentences.reduce((n, s) => n + s.shots.filter((sh) => sh.flash).length, 0)
  if (flashes > SHORTS.writer.maxFlashes) problems.push(`${flashes} flashes; at most ${SHORTS.writer.maxFlashes}`)

  const total = scriptWords(script)
  if (total < SHORTS.words.min || total > SHORTS.words.max)
    problems.push(`${total} words; a short runs ${SHORTS.words.min}-${SHORTS.words.max}`)
  return { script, problems }
}

/** The stored column, read defensively: a hand-edited or older row yields an empty script, never a throw. */
export function parseShortScript(json: string | null | undefined): ShortScript {
  if (!json) return emptyShortScript()
  try {
    const p = JSON.parse(json) as Partial<ShortScript> | null
    if (!p || typeof p !== 'object' || p.version !== 1 || !Array.isArray(p.sentences)) return emptyShortScript()
    return {
      version: 1,
      chapters: Array.isArray(p.chapters) ? p.chapters.filter((n) => Number.isInteger(n)) : [],
      sentences: p.sentences.filter((s) => s && typeof s.text === 'string' && Array.isArray(s.shots)),
      cta: typeof p.cta === 'string' && p.cta ? p.cta : SHORTS.defaultCta,
      postCopy: typeof p.postCopy === 'string' ? p.postCopy : '',
    }
  } catch {
    return emptyShortScript()
  }
}

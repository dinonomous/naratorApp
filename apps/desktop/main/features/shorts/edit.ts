/**
 * What a short's editor (the tRPC CRUD, the MCP tools) accepts, and what a harness is told about writing one (plan 32
 * S8). Pure: tools/checks/shortEdit.check.ts runs it under plain node. The script's real rules live in
 * normalizeShortScript; these schemas only fix the SHAPE and the knob bounds, so a wrong effect or an out-of-range
 * knob is a listed input error instead of a silent default.
 */
import { z } from 'zod'
import { SHORT_EFFECTS } from './prompts'
import { SHORTS } from './shorts.config'

export const KNOBS = { musicLevelDb: { min: -12, max: 12 }, voiceSpeed: { min: 0.7, max: 1.5 } } as const

const Shot = z.object({
  panelId: z.number().int(),
  atWord: z.number().int().min(0).describe('Index into sentence.split(/\\s+/) where this panel starts; the first shot is 0'),
  effect: z.enum(SHORT_EFFECTS).default('push-in'),
  flash: z.boolean().optional(),
})

const Sentence = z.object({
  text: z.string().min(1).max(600).describe('Spoken aloud; never contains the series title'),
  pauseBefore: z.number().min(0).max(SHORTS.pauseMaxSeconds).optional(),
  drop: z.literal(true).optional().describe('On exactly one sentence'),
  red: z.array(z.string().max(40)).max(6).optional().describe('Words of this sentence drawn red in the captions'),
  shots: z.array(Shot).min(1).max(12),
})

export const ShortScriptSchema = z.object({
  chapters: z.array(z.number().int()).min(1).max(SHORTS.writer.maxChapters).describe('Chapter numbers the shots come from'),
  sentences: z.array(Sentence).max(40),
  cta: z.string().max(200).optional().describe('Call to action; omitted = the default'),
  postCopy: z.string().max(500).optional().describe('One-line post caption'),
})

export const knobs = {
  musicLevelDb: z.number().min(KNOBS.musicLevelDb.min).max(KNOBS.musicLevelDb.max),
  voiceSpeed: z.number().min(KNOBS.voiceSpeed.min).max(KNOBS.voiceSpeed.max),
}

/** The message a refused script save carries: every problem, and what happens next. */
export const refusal = (problems: string[]): string =>
  `The script was not saved: ${problems.join('; ')}. Fix every one and send the whole script again.`

/** The rules a writer follows, for get_short_brief and the write_short prompt. */
export const SHORT_RULES = `A SHORT is a 9:16 recap reel under a minute, narrated by a faceless channel. You write the narration and pick a panel per stretch of words; the app voices, times, captions and renders it.

SHAPE
- ${SHORTS.words.min}-${SHORTS.words.max} words across all sentences (about ${SHORTS.wordsPerSecond} words a second). The cta is spoken after the sentences and adds about 3 s.
- Sentence 1 is the hook: the most striking or absurd situation, never backstory. Name a TYPE ("this guy", "a girl who...") before a name.
- Within two sentences: who and their problem. Then every sentence is a NEW event chained with but / until / so when / just as / meanwhile. Almost no description. End on the payoff.
- Casual, a bit irreverent, one tense, spoken sentences rarely over 18 words. Use only events from the material; invent nothing.
- NEVER the series title, in any sentence or the call to action. The cta invites viewers to the channel for the full recap.
- Exactly ONE sentence has "drop": true: the line the story turns on, between a third and two thirds in. The music hits one beat before it.
- "pauseBefore": seconds of silence before a sentence, at most ${SHORTS.pauseMaxSeconds}; use it on at most ${SHORTS.writer.maxPauses} sentences.
- "red": one or two key words of the strongest sentences, drawn red in the captions.

SHOTS (the panels on screen)
- Each sentence has shots: [{panelId, atWord, effect, flash}]. atWord indexes the sentence's words as sentence.split(/\\s+/), starting at 0; the first shot of every sentence is atWord 0; no two shots share an atWord.
- About one panel per ${Math.round(1.4 * SHORTS.wordsPerSecond)}-${Math.round(2 * SHORTS.wordsPerSecond)} words. Use only panel ids from the chapters part of the brief (the same ids get_chapter_content returns as "id"), from the chapters you list in "chapters", never text-only panels. Use a panel at most once in the whole short.
- effect: ${SHORT_EFFECTS.join(' | ')}. push-in is the default (faces), snap on the key line, pull-back for a reveal, vertical-pan only for a TALL panel (video-frame w/h well under 0.7; that column is the crop the reel shows, not the whole panel), none for a wide or busy panel.
- flash: true on a few hits and reveals, at most ${SHORTS.writer.maxFlashes} in the short (a problem if exceeded). The first panel of sentence 1 is the most striking image.

SCRIPT JSON (what update_short takes as "script")
{"chapters":[1,3],"sentences":[{"text":"...","drop":true,"pauseBefore":0.5,"red":["word"],"shots":[{"panelId":123,"atWord":0,"effect":"push-in","flash":false}]}],"cta":"...","postCopy":"..."}`

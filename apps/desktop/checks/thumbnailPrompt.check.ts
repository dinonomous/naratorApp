/**
 * Pure prompt assembly for the thumbnail generator. Three things here are load-
 * bearing and fail SILENTLY if they break — the image still generates, it is
 * just wrong — so they are pinned:
 *
 *  - the digest samples ACROSS a chapter, not its first N panels. The hook pick
 *    is looking for the climax; feeding it only the opening is why the old
 *    version's thumbnails were generic.
 *  - `panelRef`/`parsePanelRef` round-trip, because that string is the only
 *    thing tying the model's answer back to a real panel row.
 *  - the title reaches the image prompt VERBATIM and in quotes, which is what
 *    makes FLUX render it as text rather than paraphrase it.
 */
import assert from 'node:assert/strict'
import { PICK_HOOK_INSTRUCTIONS } from '../main/features/thumbnail/prompts'
import {
  buildDigest,
  buildImagePromptInstructions,
  HookPickSchema,
  panelRef,
  parsePanelRef,
  truncate,
  type ThumbnailPanelFacts,
} from '../main/features/thumbnail/prompts'

// --- panel refs round-trip -------------------------------------------------

assert.equal(panelRef(7, 41), '7:41')
assert.deepEqual(parsePanelRef('7:41'), { chapterNumber: 7, panelIndex: 41 })
assert.deepEqual(parsePanelRef(' 12 : 0 '), { chapterNumber: 12, panelIndex: 0 })
// A model that answers with prose must not resolve to panel 0. A BARE index is
// ambiguous across a multi-chapter range and must fail too — guessing chapter
// one there silently references art from the wrong chapter.
for (const junk of ['panel 41', '41', '', 'seven:41', '7:41:2', 'Chapter 7 panel 41'])
  assert.equal(parsePanelRef(junk), null, `junk ref parsed: "${junk}"`)

// ...unless the span IS one chapter, which every series-level generate is.
assert.deepEqual(parsePanelRef('41', 7), { chapterNumber: 7, panelIndex: 41 })
assert.deepEqual(parsePanelRef('9:41', 7), { chapterNumber: 9, panelIndex: 41 }, 'explicit ref must win')
assert.equal(parsePanelRef('panel 41', 7), null, 'defaultChapter must not loosen prose parsing')

// --- digest samples the WHOLE chapter --------------------------------------

const facts = (chapterNumber: number, count: number): ThumbnailPanelFacts[] =>
  Array.from({ length: count }, (_, i) => ({
    chapterNumber,
    panelIndex: i,
    scene: `scene ${i}`,
    environment: '',
    narration: `beat ${i}`,
    emotion: 'neutral',
  }))

const digest = buildDigest({
  seriesSlug: 'demo',
  series: { title: 'Demo', genre: 'action', userHints: '' },
  characters: [{ name: 'jin woo', description: 'black hair' }],
  panels: facts(7, 60),
  panelsPerChapter: 10,
})

// The climax lives at the end. Taking the first 10 panels (the old behaviour)
// would leave the last panel out entirely.
assert.ok(digest.includes('7:0'), 'digest dropped the first panel')
assert.ok(digest.includes('7:59'), 'digest dropped the last panel — it is sampling a prefix, not a spread')
assert.ok(digest.includes('--- Chapter 7 ---'))
assert.ok(digest.includes('Jin Woo'), 'cast names should be title-cased for the model')
assert.equal(
  digest.split('\n').filter((l) => l.startsWith('7:')).length,
  10,
  'panelsPerChapter not respected',
)

// Multi-chapter ranges: every chapter contributes, in ascending order, and each
// is separately capped — a 6-chapter range must not be swallowed by chapter 1.
const multi = buildDigest({
  seriesSlug: 'demo',
  series: undefined,
  characters: [],
  panels: [...facts(9, 40), ...facts(7, 40), ...facts(8, 40)],
  panelsPerChapter: 5,
})
assert.deepEqual(
  multi.split('\n').filter((l) => l.startsWith('--- Chapter')),
  ['--- Chapter 7 ---', '--- Chapter 8 ---', '--- Chapter 9 ---'],
  'chapters out of order in the digest',
)
for (const ch of [7, 8, 9])
  assert.equal(multi.split('\n').filter((l) => l.startsWith(`${ch}:`)).length, 5)

// A panel with neither narration nor vision is noise, not a blank line.
const sparse = buildDigest({
  seriesSlug: 'demo',
  series: undefined,
  characters: [],
  panels: [{ chapterNumber: 1, panelIndex: 0, scene: null, environment: '', narration: '', emotion: '' }],
  panelsPerChapter: 10,
})
assert.ok(!sparse.includes('1:0'), 'empty panel leaked into the digest')

// --- the image prompt carries hook, beats and title ------------------------

const beats = ['Davina realises what she did', 'the body on the marble floor', 'the manor burning']
const withTitle = buildImagePromptInstructions('Davina learns she caused a death.', beats, 'Chapters 19-24')

assert.ok(withTitle.includes('"CHAPTERS 19-24"'), 'title not quoted+uppercased for the image model')
assert.ok(withTitle.includes('BOLD'), 'bold direction lost')
assert.ok(withTitle.includes('Davina learns she caused a death.'), 'hook lost')
// Every beat must survive, numbered — a dropped beat is a thumbnail that sells
// a mood instead of the story, which is the failure this whole field exists for.
for (const [i, b] of beats.entries())
  assert.ok(withTitle.includes(`${i + 1}. ${b}`), `beat ${i + 1} missing from the image prompt`)

// The ground rules are the contract with the image model. Each of these traces
// to an observed failure: a square canvas beside a black void, a single figure
// emoting at nothing, traced source line art, and cleavage standing in for a hook.
for (const rule of [
  'full-bleed',
  'black bars',
  'FOREGROUND',
  'MIDGROUND',
  'BACKGROUND',
  'Shallow depth of field',
  // Anatomy. Observed on 'Chapters 13-18': the beat "a bullet catches her
  // mid-air, she spins with the impact" produced a figure with no pelvis, a
  // backward-bending knee and a torso twisted off its own hips. Airborne +
  // twisting + foreshortened + full-body is the worst case for every image
  // model, so the pose constructions are named and banned rather than the
  // framing being constrained — a wide or full-figure shot is still fine.
  'ANATOMY',
  'anatomically coherent',
  'mid-somersault',
  'extreme foreshortening',
  'do NOT need a flying body',
  'GLOSSY MODERN ANIME KEY VISUAL',
  'copyright',
  'Sexualisation is NEVER the hook',
  // The character sheet. Identity drifted when this was one clause competing
  // with forty lines of composition rules, so it is now its own numbered step
  // and each of these fields is named individually.
  'THE CHARACTER SHEET',
  'WARDROBE, GARMENT BY GARMENT',
  'TRANSCRIBE that sheet into the final prompt',
])
  assert.ok(withTitle.includes(rule), `ground rule dropped: "${rule}"`)

// The style firewall: identity from the panels, rendering NOT from the panels.
// Reference art may be attached to the image call, so the prompt itself has to
// carry the override — an instruction the writer omits is one the image model
// never sees.
assert.ok(
  withTitle.includes("CHARACTERS' IDENTITY ONLY"),
  'reference identity-only scoping lost — this is the copyright guard, not a preference',
)
assert.ok(
  /must\s+NOT be copied/.test(withTitle),
  'style-copy prohibition lost',
)

// A model told to leave room for text paints a literal black void (observed on
// flux.2-pro). The instruction must forbid that, not merely request space.
assert.ok(withTitle.includes('NEVER ask for a blank, black, or empty area'), 'void prohibition lost')

// No title must mean "no readable text", not an empty pair of quotes.
const noTitle = buildImagePromptInstructions('A quiet beat.', [], '   ')
assert.ok(!noTitle.includes('""'), 'empty title produced empty quotes')
assert.ok(noTitle.includes('no readable text anywhere'), 'missing no-text instruction')
assert.ok(noTitle.includes('none given'), 'no-beats fallback lost')

// --- schema ----------------------------------------------------------------

const parsed = HookPickSchema.parse({ hook: 'x', panelRefs: ['7:1'] })
assert.deepEqual(parsed.beats, [], 'beats must default to empty, not undefined')
assert.deepEqual(parsed.chapterPeaks, [], 'chapterPeaks must default to empty, not undefined')
assert.equal(parsed.title_text, '')
assert.equal(parsed.reason, '')
assert.deepEqual(HookPickSchema.parse({ hook: 'x', panelRefs: [], beats: ['a', 'b'] }).beats, ['a', 'b'])
assert.throws(() => HookPickSchema.parse({ hook: 'x', panelRefs: [7] }), 'numeric refs should be rejected')
assert.throws(() => HookPickSchema.parse({ panelRefs: [] }), 'hook is required')

// --- the hook pick must survey before it chooses ---------------------------

// Traced to a real miss on 'Chapters 13-18': the model returned a hacking beat
// from ch18 (the tail of an 18k-token digest) while "a bullet catches her
// mid-air" sat in ch16 and was verified present in the digest. Prose telling it
// "not merely the last thing that happened" was already there and did not work;
// the survey step and these two named biases are what replaced it.
for (const rule of [
  'chapterPeaks',
  'one line for EACH chapter',
  'nearest the END',
  'Frequency is not weight',
  'irreversible physical stakes',
])
  assert.ok(PICK_HOOK_INSTRUCTIONS.includes(rule), `anti-recency rule dropped: "${rule}"`)

// The survey has to come before the choice in the text, or it is just another
// field the model fills in after it has already decided.
assert.ok(
  PICK_HOOK_INSTRUCTIONS.indexOf('chapterPeaks') < PICK_HOOK_INSTRUCTIONS.indexOf('- hook:'),
  'chapterPeaks must be requested BEFORE hook',
)

// --- truncate --------------------------------------------------------------

assert.equal(truncate('  abc  ', 10), 'abc')
assert.equal(truncate('abcdefghij', 5), 'ab...')
assert.equal(truncate('abcde', 5), 'abcde')

console.log('thumbnailPrompt.check.ts OK')

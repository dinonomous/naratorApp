/** Output contracts shared by every mode (the rules themselves: contract.ts and houseStyle.ts). */

/**
 * The `tag` pass's output contract — two jobs in one schema-enforced call:
 * assigning narrate's segments to panels, and tagging emotion/intensity/hooks.
 *
 * It returns segment RANGES, never text. Asked for the text it rewrote it —
 * quotes added, third person flipped to first, words dropped — and every edit
 * reached TTS as narration nobody wrote. splitIntoSegments does the cutting, so
 * an illegal cut and an altered word are both now unrepresentable rather than
 * merely forbidden. That is also why this block no longer describes where a cut
 * may land: the segment boundaries ARE that rule.
 */
export const TAG_OUTPUT = `━━ OUTPUT ━━
You are given a finished narration for this batch, cut into numbered SEGMENTS — one continuous
telling, written with no awareness of panel boundaries — and the panel facts it was written from.
Assign those segments to the panels they belong to, in order, and tag each panel with
emotion/intensity/hooks.

One entry per panel_id below.
- from / to — the 1-based, inclusive range of NARRATION SEGMENTS that belongs to this panel.
  The segments are numbered in <narration_segments>; they are already cut at every point a speaker could stop, so
  any range you name is landable out loud. You choose the range, never the words: nothing you
  return becomes text, so there is nothing to rewrite, tidy or re-punctuate.
  A panel with nothing corresponding to it gets from 0, to 0 — that panel is CUT from the finished
  video, so leave it 0 rather than inventing coverage for it.

  Work through the panels in order and the segments in order. Ranges must not overlap: each
  segment is spoken aloud once, so giving one to two panels makes the viewer hear it twice.
  Most panels take one or two segments. Every segment should end up on some panel; don't leave
  content stranded between two ranges.

  A sentence spanning several segments usually belongs to ONE panel — split it only when its
  subject MOVES, i.e. the later segments describe what a LATER panel's facts show. "He charges,
  and by the time she turns, the room is empty" is three panels of art in one sentence: giving all
  of it to the first holds that panel on screen for three panels' worth of speech while the other
  two get nothing. Splitting a sentence whose parts all describe the same panel is wrong — evening
  out line lengths is not a reason.

How to choose the rest:
- emotion — "warmth" means affection, intimacy, fluster, longing, a charged look, comfort between
  characters. Use it for those beats instead of "tension": tension means threat or dread, and
  tagging a romantic or tender moment as tension makes the backend read it aloud like a threat. A
  scene can be charged and warm at once; if what is building is closeness rather than danger, it is
  warmth. "humor" is for beats that are actually funny, not merely light.
- intensity — a decimal from 0.0 to 1.0, NOT a 1-10 rating. 0.3 is routine, 0.6 is a strong beat,
  0.9 is a peak. Higher values are how the backend knows to slow down and leave room, so keep
  routine action moderate and save the top of the range for emotional peaks and dread.
- open_hook — "" on almost every panel. Set it only when THIS panel's line plants a genuinely new
  question the audience will want answered later (a hidden identity, an unexplained object, a
  threat not yet understood): one short sentence stating the question, not the scene. Never restate
  a question already listed under "### Open Story Threads" in <open_threads>.
- resolved_hook — "" on almost every panel. Set it only when THIS panel's line pays off one of the
  threads listed under "### Open Story Threads" in <open_threads>, and quote or closely paraphrase a fragment of
  that thread's original wording so it can be matched to the one it resolves. Not a new sentence.`

export const CHAPTER_OPEN_BLOCK = `━━ CHAPTER OPEN ━━
This batch includes panel 1. Open mid-consequence or mid-stakes — never a thesis or scene-setting preamble.
Follow your mode's HOOK rules. Drop the viewer into consequence, not setup.

A new chapter is not automatically a continuation of the last one's exact scene, mood, or character
pairing — it can pick up seconds later, or jump to a different time, place, or grouping of characters
entirely. Ground the opening beats in what THIS chapter's panel facts actually show, not in how the
previous chapter summary ended. If they do connect, let that connection come from the panels
themselves, not from assuming the last scene simply continues.`

/** Only the SELECTED person's block is sent — the other two are dead weight in the prompt. */
const ACTIVE_PERSON_BLOCKS: Record<string, string> = {
  third: `━━ ACTIVE PERSON (this series) ━━
Third person throughout the chapter, never first or second. (How to name people is under NAMES in your style.)`,
  first: `━━ ACTIVE PERSON (this series) ━━
First person throughout the entire chapter. The narrator IS the POV character. Never switch to
third or second, and never switch mid-chapter — this is locked for the whole series.`,
  interior_peaks: `━━ ACTIVE PERSON (this series) ━━
Third person with interior peaks, never first or second. Standard lines stay external and concrete.
At a name reveal, decision, realization, or the moment something breaks: one interior line that gets
so close it feels first person without switching grammar — short, present tense, stripped of "she
thought" or "she felt" — then straight back to third person.

  Standard:      "The headmistress said the name. She went very still."
  Interior peak: "That name. She knew it."
  Standard:      "Her fingers found the pendant."

One sentence maximum, never two in a row.`,
}

export function getActivePersonBlock(narrationPerson: string): string {
  return ACTIVE_PERSON_BLOCKS[narrationPerson] ?? ACTIVE_PERSON_BLOCKS.third
}

const STRESS_MARKER_RE = /\[([^\]]+)\]\(([^)]*)\)/g
const BARE_BRACKET_RE = /\[([^\]]+)\](?!\()/g
/** Story memory's chapter references (`[ch12]`, `[ch3–9]`, storyMemory.ts): removed whole, never read out as "ch12". */
const CHAPTER_TAG_RE = /\s*\[ch\s?\d+(?:\s?[–-]\s?\d+)?\]/gi
const ASTERISK_RE = /\*+([^*]+)\*+/g
/** A tag the prompt's XML-style blocks taught the model (`<style>`, `</panel_facts>`). Letters and underscores only, so `{#3|…}` and `{n1|…}` never match. */
const STRAY_TAG_RE = /<\/?[A-Za-z_]+>/g

/** Strip TTS-hostile markup and stray artifacts from narration before persist/TTS. */
export function cleanNarrationText(text: string): string {
  if (!text) return text
  let out = text.replace(STRESS_MARKER_RE, '$1')
  out = out.replace(/\[(pause|sigh|laugh|breath|cough)\]/gi, '')
  out = out.replace(CHAPTER_TAG_RE, '')
  out = out.replace(BARE_BRACKET_RE, '$1')
  out = out.replace(ASTERISK_RE, '$1')
  out = out.replace(STRAY_TAG_RE, '')
  // An em dash reads as a hard stop or a glitch in the voice; models write them however often they are told not to.
  out = out.replace(/\s*—\s*/g, ', ').replace(/^,\s*/, '')
  out = out.replace(/\s{2,}/g, ' ')
  return out.trim()
}

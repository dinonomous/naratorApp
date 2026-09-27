import { z } from 'zod'
import { LANGUAGE_BLOCK } from '~/features/narration/prompts/narration'

/**
 * End-credits narration — a short spoken pivot from "the recap just ended"
 * into a subscribe/like/comment ask, read over the looping end-credits
 * background (see main/features/video/videoRender.ts::renderEndCredits). Deliberately
 * NOT built from CHANNEL_DNA_CORE/ACTION_DNA — those are tuned for panel-by-panel
 * combat/story narration and would drag ~150 lines of banned-word/combat rules
 * into a 3-5 sentence CTA that doesn't need them.
 */

export const OutroSchema = z.object({ text: z.string() })

/**
 * One fixed voice, deliberately not colored per narrator personality mode —
 * the whole point is a jolt: the recap has held the viewer in a calm/tense
 * story trance for several minutes, and the outro's job is to snap that and
 * replace it with real urgency. A quiet Ghost-style understatement here would
 * undercut that snap, so unlike narration itself, this register does not vary
 * by mode.
 */
const VOICE = `Energetic, urgent, fast — the tonal opposite of the calm recap voice that was just
playing. The story trance breaks HERE. This should feel like the volume and pace both jump up a
notch the instant it starts: the viewer should feel a jolt, not a fade-out.
Create real anxiety about missing out — the next chapter, the drama not resolved yet, the
comment/theory train they're not part of if they scroll past. Not fake hype, not "content-creator
voice" — urgency that comes from actually caring whether they stick around.`

export interface OutroPromptInput {
  /** The exact final narration line the last member chapter ended on. */
  closingLine: string
  /** True if this series has at least one other range already rendered/published. */
  hasPreviousRanges: boolean
  /**
   * 'en' (default) or 'hi' — config.narrationLanguage. The outro is SPOKEN by
   * the same voice as the narration, so leaving it English while the chapter is
   * Hindi ends the video on a sentence the voice has to mispronounce.
   */
  language?: string
}

export function buildOutroPrompt(input: OutroPromptInput): string {
  return `You write the end-credits line for a manhwa recap YouTube video — the moment right after
the story stops and the video pivots to the channel asking for a subscribe/like/comment. This is
spoken narration read aloud over a looping highlight-reel background, not on-screen text.

VOICE: ${VOICE}

THE PIVOT — this is the whole job:
Do not summarize the chapter and do not re-describe what just happened. Snap off the exact FEELING
or IDEA of the closing line below and slingshot it, in one motion, into urgent, direct-to-viewer
energy. The join is fast, not gentle — this is a gear change, not a fade.
Good pivot (given a closing line about a character learning a lesson — 2 sentences, 21 words):
  "He learned that the hard way. Subscribe now, because the next chapter drops soon and you don't
  want to be behind."
Bad — not because it's wrong content, because it's three sentences trying to hit every beat and
reads like a checklist instead of one urgent thought:
  "He learned that the hard way, but you can avoid the pain entirely by hitting subscribe right now
  before the next chapter drops. Like the video and comment what you want to see. Your feedback
  shapes what comes next."

THE CLOSING LINE THIS VIDEO JUST ENDED ON:
"${input.closingLine}"

PRIORITY, not a checklist — a jolt this short cannot fit everything, so rank it:
1. Subscribe, framed with real urgency (this one is load-bearing, always include it).
2. The next chapters are coming soon.
3. If it fits naturally, without a bolted-on extra clause: like/comment, or asking what to improve.
${input.hasPreviousRanges ? 'If it genuinely fits: earlier chapters are already up.' : ''}
Cut from the bottom of this list before you cut length. A tight two-beat line beats a crammed
four-beat one — completeness is not the goal here, the jolt is.

HARD RULES:
- HARD CAP: 30 words. Read it back — if it's over, cut a clause, don't just trim words from each one.
- 1 sentence is often correct. 2 short ones is the max. Never 3+.
- Plain text only: no asterisks, no markdown, no em dashes (use a comma or period instead).
- Never say the series' own name.
- Banned outright — these are the exact stock phrases every recap channel uses, and hearing one is
  the tell that this failed: "smash that like button", "let me know in the comments", "don't forget
  to", "make sure to", "thanks for watching", "your feedback is what actually shapes". If your first
  draft reaches for one of these, the real line is the specific, urgent thing underneath it — say
  that instead.

${LANGUAGE_BLOCK[input.language ?? 'en'] ? `\n${LANGUAGE_BLOCK[input.language ?? 'en']}\nThe banned stock phrases above are English examples — the rule is the register, not the words.\n` : ''}
Return only the finished line(s) as "text" in the JSON output.`
}

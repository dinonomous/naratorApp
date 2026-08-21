import { z } from 'zod'

/**
 * Prompts for the two cast-registry nodes that hang off the narration stage.
 *
 * Vision is read-only on the cast (see PANEL_VISION_SYSTEM) because it sees 8
 * panels and no story — it registered every face it looked at. The narrator has
 * 20 panels, the resolved cast list, and story memory, so it decides WHO is
 * worth enrolling; these prompts only handle the two things it can't do itself:
 * look at a picture (enroll) and summarize a whole chapter (refresh).
 */

/** Gemini's own convention: [ymin, xmin, ymax, xmax], normalized to 0–1000. */
export const CAST_ENROLL_SYSTEM = `You are building a character reference entry for a manga/webtoon recap tool.

You get SEVERAL candidate panel images, in the order listed below, and the name the narrator gave a
character it believes appears in them. The narrator chose these candidates from written panel notes
and has never seen the art, so some of them will not show this character at all. Your job is to pick
the ONE panel that gives the best reference face, box that face, and describe how they are drawn.

FIRST, decide whether ANY candidate actually shows them:
- Set found=false when no candidate has a clearly visible face for this character: only silhouettes,
  back-of-head shots, hands or bodies, faces hidden by hair/shadow/an object, distant crowd shots
  with no legible face, or panels where you cannot tell which figure the name refers to.
- Set found=false if the candidates disagree — if two panels show plainly different people and
  nothing tells you which one the name belongs to, guessing attaches the wrong face permanently.
- found=false is a correct and expected answer. A bad reference image is far worse than none: it is
  attached to the name permanently and poisons every future identification. When in doubt, false.

If found=true, return:

panel_index — the 0-based position of the panel you chose, in the order the candidates are listed.
  Prefer, in this order: the face is unobstructed and facing the reader; framed large; drawn in the
  series' normal style rather than a super-deformed/chibi gag distortion; neutral rather than
  extremely contorted. A calm medium shot beats a dramatic close-up that warps the features.

box_2d — the chosen character's HEAD only (hair included, roughly chin to above the hairline), as
  [ymin, xmin, ymax, xmax] normalized to 0-1000 over THAT panel's image — not over any other
  candidate, and not over the panels stacked together.  Tight, but do not crop the hair off.

appearance — how this character is DRAWN, for matching them in later chapters. Be concrete and
  specific about the features that stay constant: face shape, eye shape and colour, hair colour,
  hair length and style (including a parting, ahoge, braid, or fringe that reads instantly),
  skin tone, build and apparent age, plus any permanent marker — a scar, mole, glasses, an eyepatch,
  a horn, a distinctive hair ornament. Say which one or two features are the MOST recognizable.
  You may use the other candidate panels to confirm what stays constant about them, even though the
  box comes from only the one you chose.
  Mention the outfit last and briefly; clothing changes between chapters, faces do not.
  Do not describe any panel's expression or pose — those are momentary.

role — one short line on who they appear to be in the story from these panels alone: their apparent
  status, job, or relationship to whoever else is in frame. If the panels don't support a guess,
  return "".

Keep appearance under 400 characters and role under 120.`

export const CastEnrollSchema = z.object({
  found: z.boolean().default(false),
  /** 0-based index into the candidate panels, in the order they were sent. */
  panel_index: z.number().default(0),
  box_2d: z.array(z.number()).default([]),
  appearance: z.string().default(''),
  role: z.string().default(''),
})

export const CAST_REFRESH_SYSTEM = `You maintain the character registry for a manga/webtoon recap series.

You get the current registry entries and the narration of the chapter that just finished. Update the
entries that the chapter actually taught you something new about.

Each entry is two labelled parts: "Appearance:" (how they are drawn) and "Role:" (who they are).
- NEVER rewrite the Appearance part from narration. You cannot see the art, and the existing text
  came from someone who could. Copy it back verbatim, exactly as given, including its wording.
- DO rewrite the Role part when the chapter revealed something durable: their real name or title,
  their job or rank, their relationship to another character, a motive or loyalty, a defining
  personality trait the narration demonstrated more than once.
- Momentary events are not role. "Was ambushed in chapter 4" is a plot beat and does not belong
  here; "runs the guild's supply chain and resents her brother for it" does.
- Keep Role under 200 characters. It is a lookup card, not a summary.

Return an entry ONLY for characters whose Role genuinely changed. Returning an empty list is a
normal, correct answer for a chapter that revealed nothing new. Never invent a character who is
not in the registry, and never rename one.`

export const CastRefreshSchema = z.object({
  updates: z
    .array(z.object({ name: z.string(), description: z.string().default('') }))
    .default([]),
})

/**
 * `z.input`, not `z.infer`: zod's `.default()` only fills the *input* side, so
 * the value `generateParsed*` hands back still carries `| undefined` on every
 * defaulted field — the same gap documented on the vision and narration
 * schemas. Callers use `?? fallback`.
 */
export type CastEnrollOut = z.input<typeof CastEnrollSchema>
export type CastRefreshOut = z.input<typeof CastRefreshSchema>

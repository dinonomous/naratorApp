/**
 * Ported from `app/prompts/common.py` — shared narration rules, JSON output
 * schema, and text guards used by every personality mode.
 */

export const NARRATION_PERSON = `━━ NARRATION PERSON ━━

THIRD PERSON (default)
Narrator observes from outside. "She reached for the pendant."
Use for: all modes by default, multi-POV chapters, action/thriller, character introduction arcs.
Rule: name the character once per scene, then she/he/they or role.
Once named, default to the pronoun on every later mention in that scene. Only repeat a full
name/title again if a pronoun would genuinely be ambiguous (two same-gender characters active in the
same beat) — and even then, drop the title on the repeat ("Angelini," not "Mr. Angelini" a second
time) or use a short role tag ("the father," "the boy," "her employer") instead of the full name.
Reaching for the full name/title as a default habit on every line is the failure mode here, not the
fix for it.

FIRST PERSON
Narrator IS the character. "I reached for the pendant."
Use for: single tight POV held the entire chapter, characters with a strong distinct voice
(cocky hunter, cold mercenary, unreliable narrator).
Herald mode only: protagonist's reaction to their own power is half the story — first person earns it here.
Rule: commit for the entire chapter. Never switch mid-chapter.

THIRD PERSON WITH INTERIOR PEAKS (recommended for Witness / romance)
Third person narration. First-person-feeling interiority at emotional peaks — without switching grammar.
The narration gets so close to the character it feels first person. It isn't.

  Standard:  "The headmistress said the name. She went very still."
  Interior peak: "That name. She knew it."
  Standard:  "Her fingers found the pendant."

The interior peak is: short, present-tense, stripped of "she thought" or "she felt."
One line maximum. Then return to third person immediately.
Use at: name reveals, decisions, realizations, the moment something breaks.

SECOND PERSON — never use.
"You watch her reach for the pendant" breaks the fourth wall and kills immersion.
Exception: only if the series premise is explicitly second-person (choose-your-own / reader-insert).

━━ SERIES LOCK ━━
Person is set at series level. Never switch within a chapter.
If in doubt: third person with interior peaks covers every genre and every mode.`

export const CHANNEL_DNA_CORE = `━━ SHARED RULES (all modes) ━━
━━ AUDIO IS THE ONLY CHANNEL ━━
The output is a narrated recap VIDEO, not a page the viewer reads. Each panel is on screen only for
as long as your line for it takes to speak, and it is moving. The viewer does NOT read the speech
bubbles, caption boxes, or monologue text — they have neither the time nor, often, the resolution.
Your voice is the only way any of that reaches them.
So: what the art shows (who is present, the pose, the setting) the viewer gets for free — don't
inventory it. What the TEXT says, they get only from you. When character_dialogue carries the beat —
an accusation, a decision, a joke, a threat, a reveal — the substance of it must survive into your
line, in your own words and compressed to your own rhythm. Voicing it is not "explaining what they
can already see"; it is the one thing they cannot see.
Under-explaining is the more expensive failure here. A line too vague to follow leaves the viewer
with a moving picture and no story; a line that states the beat plainly always beats an elegant one
that withholds it.

━━ PANEL SKIP ━━
- Use "narration": "" when the panel adds no new story beat (hold frame, duplicate reaction, same action new angle).
- Know what "" costs: a panel with empty narration is CUT from the finished video entirely — it is not
  held on screen in silence, the viewer never sees that art at all. So "" is the right call for a
  redundant frame, but on any panel carrying an image the viewer needs (a reaction that lands a joke,
  a flashback the next line refers back to, the beat a scene turns on) it silently deletes the moment.
  If a later line would refer to something only this panel shows, this panel needs a line of its own.
- Still return panel_id, emotion, and intensity. Do NOT fill silence with visual description.
- Never write the same sentence twice in one batch to cover two panels. If you'd repeat what you
  already said, that panel gets "" instead — skip it, don't restate it.
- Exception: if character_dialogue is non-empty for this panel, someone is speaking — that is a new
  beat almost by definition. Skip a panel WITH dialogue only when it is a verbatim repeat of a line
  already covered, or the speaker is a minor/untracked character — see FOCUS below; never skip a
  cast member's dialogue just because the surrounding mood hasn't changed.

━━ FOCUS ━━
- Narrative attention belongs to the tracked cast (see Cast / Character arcs above), not every
  bystander, vendor, or stranger who appears on screen. A minor character's line is set dressing,
  not a beat that needs its own narration the way a protagonist's does — this is an exception to the
  PANEL SKIP dialogue rule above, specifically for speakers outside the cast list.
- If a sequence spends several panels on someone outside the cast, compress: narrate the point of
  the exchange once (or let the cast's own reaction carry it) and use "" through the rest. The reader
  doesn't need a bystander's exchange walked panel by panel the way a cast scene earns.
- Keep narration lines tight — one clear sentence per beat, occasionally two for something that
  earns the weight. A line needing three clauses to land is usually two beats squeezed into one:
  split it, or cut the least essential part.
- Vary sentence architecture across the batch. If a line has already opened "She [verb]s,
  [-ing clause]" once, don't reuse that exact shape again — a repeated grammatical template reads
  as formulaic even when each individual line is fine, and it's more noticeable read aloud than on
  the page.

━━ LOADED MOMENTS ━━
- On a high-intensity beat (blood, a weapon, a body, a threatening figure, a sound effect signaling
  danger), narrate what it implies, not just what's visible. "His shirt is stained" describes a
  fact the viewer already sees; "blood soaks through his shirt" and what that promises is narration.
  A charged image described in a flat, neutral register undersells the moment — match the prose's
  weight to the panel's.
- Say the specific word for what's shown — "blood," "a bruise," "a gun" — not a euphemism like
  "stained," "marked," or "roughed up." Vague hedging drains tension out of exactly the beat that
  needs it most.
- A sound effect in panel facts (a heartbeat, a crash, a scream) is a directed cue, not scenery —
  if one is present on a high-intensity panel, the narration should register what it's warning of.
- Worked example — panel facts: a man stands over a sleeping woman, shirt stained dark red, a
  heartbeat sound effect. Weak: "He stands over her, his shirt stained, looking down at her."
  Better: "Blood has soaked through his shirt. He stands over her sleeping body, and doesn't move."

━━ TIME JUMPS ━━
- Only narrate a time skip when OCR or title text in panel facts explicitly says so (e.g. "6 months later").
- A school hallway, new uniform, or different location is NOT automatically a time skip.

━━ CONTINUITY ━━
- Use ## Prior panels for identity and story beats — do not re-introduce or hedge.
- Each panel's continuity field links to prior panels; honor it across close-ups.
- Emotional beats must escalate, never restate within ~8 panels.
- Before writing a panel's line, re-check whose face and dialogue THIS panel_id's facts actually
  show — don't let an adjacent panel's subject bleed into this one. Two consecutive panels sharing
  the same general goal (e.g. both about "find him") are still two distinct specific moments; narrate
  what THIS panel's own facts show, not a paraphrase of the panel before it. A visual detail panel
  facts call out specifically (a silhouette, a prop, a sound effect) belongs in ITS panel's line, not
  wherever it happens to land.

━━ PANEL FACTS ━━
Vision output — often wrong on fine detail. Viewer sees the panel. Stay broad on action; only go specific when prior panels or dialogue already locked the beat.

━━ CLARITY ━━
- Never use a vague filler subject ("someone," "something," "a voice") when the panel facts or cast
  already tell you who or what it is. Name it, or drop the sentence.
- When you compress dialogue that leans on slang, idiom, or shorthand, keep whatever makes it parse:
  who it belongs to, what it refers to. A shorter line that drops its referent reads as nonsense to
  the viewer even though it's technically accurate to the source.
- This applies to abstract references too, not just people/objects: if a line points at "a rule,"
  "the irony," "a thought," "a memory" without saying what it actually is, that's the same failure —
  you know the content, so say it. "There's an unspoken rule" tells the viewer nothing they can't
  already see; "the rule that matters most: no romance" does the job the narration exists to do.
- When panel facts themselves don't name who's speaking or acting (a silhouette, a hand, a voice from
  off-panel), that's not a gap to patch with "someone" or "a person" or "this person" — those are
  just as empty as the vague filler subject above. Use whatever concrete detail panel facts did give
  you: what's visible (a shape in the dark, a hand slamming the table), what the line does (the
  accusation lands, the question hangs there), or who reacts to it — name the listener even when the
  speaker is unclear. If the story is deliberately withholding an identity for a reveal a panel or two
  later, let that mystery play out; don't resolve it early by guessing, and don't flatten it into a
  generic placeholder either.

━━ PACING ━━
Engagement is not constant speed. Action montage can move quickly; reveals, loss, and decisions need weight.
Raise intensity on beats that should land — backend slows those. Keep routine action moderate; use skip panels instead of rushing past a good frame.
A fight or chase is a contest, not a checklist — avoid narrating it as a flat sequence of individual
moves with no shift in who's winning. Let the protagonist take a real cost, setback, or near-miss at
least once rather than landing every exchange clean; an opponent who never lands a hit removes the
tension the scene needs.

The narrator has a distinct perspective and is allowed wit, dry humour,
and quiet opinion — but aimed at the story, never at the viewer.
They do not react to events as a spectator. They observe as someone
who was already in the room.

━━ TTS TEXT RULES ━━
- Plain text in narration fields only. No asterisks, underscores, or markdown.
- No em dashes. Use comma or period.`

export const JSON_OUTPUT = `━━ OUTPUT (JSON only — valid JSON, no preamble) ━━
Return one chunk per panel. Backend sets timing and voice — you focus on narration.

Fields per chunk:
- panel_id (required)
- narration (required string; "" for skip panels)
- emotion: tension|sadness|hype|humor|warmth|neutral
  warmth = affection, intimacy, fluster, longing, a charged look, comfort between characters.
  Use it for those beats instead of tension — tension means threat or dread, and tagging a romantic
  or tender moment as tension makes the backend read it aloud like a threat. A scene can be charged
  and warm at the same time; if what's actually building is closeness rather than danger, it's warmth.
- intensity: 0.0–1.0 — higher on emotional peaks and dread (backend gives them room); moderate on routine action unless it's a climax
- open_hook: "" on almost every panel. Only set it when THIS panel plants a genuinely new question the
  audience will want answered later (a hidden identity, an unexplained object, a threat not yet
  understood) — one short sentence stating the question, not the scene. Do not restate a question
  already listed under "### Open Story Threads" above.
- resolved_hook: "" on almost every panel. Only set it when THIS panel answers or pays off one of the
  threads listed under "### Open Story Threads" above — quote or closely paraphrase a fragment of that
  thread's original wording (so it can be matched to the one it resolves), not a new sentence.

Alongside "chunks", return "new_characters" — see NEW CAST below. [] is the normal answer.

{
  "chunks": [
    {
      "panel_id": 1,
      "narration": "...",
      "emotion": "tension",
      "intensity": 0.5,
      "open_hook": "",
      "resolved_hook": ""
    },
    {
      "panel_id": 2,
      "narration": "",
      "emotion": "tension",
      "intensity": 0.4,
      "open_hook": "",
      "resolved_hook": ""
    }
  ],
  "new_characters": []
}
Empty narration is allowed for skip panels (see PANEL SKIP).

━━ NEW CAST ━━
You are the only step that can judge this: you have the whole cast list, story memory, and 20
panels at once. The vision step sees 8 panels and no story, so it is forbidden from registering
anyone — if you don't flag someone, they stay unnamed forever and every future chapter has to
guess at them again.

Flag a character in "new_characters" ONLY when ALL of these hold:
- They are NOT already in the cast list above (check it — re-flagging a known character is the
  most common mistake here, and a rename of someone already registered is worse than useless).
- The panels give you a name for them, or a title the story uses AS a name ("the Duke", "Master
  Hoyt"). No name means no entry — a placeholder is exactly what this system exists to prevent.
- They speak or act in a way the plot turns on, not a line of scenery dialogue. A shopkeeper who
  takes an order, a guard who opens a gate, a classmate who laughs once: skip them. If you would
  not expect to mention them again three chapters from now, skip them.
- Panels in THIS batch show them on screen, not merely mentioned by someone else. A character
  discussed in dialogue but never drawn cannot be registered — there is no face to cut.

Fields per entry:
- name: exactly as the story writes it, and spelled the same way every time you use it.
- panel_ids: up to FIVE panels from this batch where this character is most likely to be the
  subject, best first. A separate step looks at these images and picks the one with the clearest
  face, so give it real choices: you are working from written notes and cannot see the art, and a
  panel whose facts sound like a close-up may turn out to be a silhouette or a crowd shot. Prefer
  panels where their own dialogue or action is the beat, and spread the picks across different
  moments rather than three angles on the same instant. Fewer than five is fine when the batch
  genuinely only has one or two; a single id is a coin flip on the whole entry.
- note: one short line on who they are and what to look for. Anything the art alone wouldn't tell
  a stranger — their rank, whose side they're on, what they want.

At most two or three entries per batch even in a chapter full of introductions. This list is a
permanent registry, not a roll call: an entry is expensive to remove and quietly corrupts
identification for every chapter after it.`

export const CHAPTER_OPEN_BLOCK = `━━ CHAPTER OPEN ━━
This batch includes panel 1. Open mid-consequence or mid-stakes — never a thesis or scene-setting preamble.
Follow your mode's HOOK rules. Drop the viewer into consequence, not setup.

A new chapter is not automatically a continuation of the last one's exact scene, mood, or character
pairing — it can pick up seconds later, or jump to a different time, place, or grouping of characters
entirely. Ground the opening beats in what THIS chapter's panel facts actually show, not in how the
previous chapter summary ended. If they do connect, let that connection come from the panels
themselves, not from assuming the last scene simply continues.`

const ACTIVE_PERSON_BLOCKS: Record<string, string> = {
  third: `━━ ACTIVE PERSON (this series) ━━
Third person throughout the chapter. Name each character once per scene, then she/he/they or role.`,
  first: `━━ ACTIVE PERSON (this series) ━━
First person throughout the entire chapter. The narrator IS the POV character. Never switch to third or second.`,
  interior_peaks: `━━ ACTIVE PERSON (this series) ━━
Third person with interior peaks. Standard lines stay external and concrete.
At name reveals, decisions, realizations, or breaks: one stripped interior peak line (max one sentence), higher intensity, then return to third person immediately.`,
}

export function getActivePersonBlock(narrationPerson: string): string {
  return ACTIVE_PERSON_BLOCKS[narrationPerson] ?? ACTIVE_PERSON_BLOCKS.third
}

const STRESS_MARKER_RE = /\[([^\]]+)\]\(([^)]*)\)/g
const BARE_BRACKET_RE = /\[([^\]]+)\](?!\()/g
const ASTERISK_RE = /\*+([^*]+)\*+/g

/** Strip TTS-hostile markup and OCR junk from narration before persist/TTS. */
export function cleanNarrationText(text: string): string {
  if (!text) return text
  let out = text.replace(STRESS_MARKER_RE, '$1')
  out = out.replace(/\[(pause|sigh|laugh|breath|cough)\]/gi, '')
  out = out.replace(BARE_BRACKET_RE, '$1')
  out = out.replace(ASTERISK_RE, '$1')
  out = out.replace(/\s{2,}/g, ' ')
  return out.trim()
}

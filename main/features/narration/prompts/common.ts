/**
 * Ported from `app/prompts/common.py` — shared narration rules, JSON output
 * schema, and text guards used by every personality mode.
 */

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
The beat has to survive, however few words you use. A line the viewer cannot follow leaves them with
a moving picture and no story, and a plain statement always beats an elegant evasion. That is a test
of what the line CARRIES, never of how long it is — a four-word line that lands the beat has passed.

ONE EXCEPTION TO "THE ART IS FREE": the ABNORMAL. Free only ever covered the ordinary. When the page
breaks the rules of its own world — a man standing on nothing, a barrier snapping shut, an aura,
eyes lit from inside, a cliff coming apart, a body doing what a body cannot, or a scale the viewer
needs told (a drop with no bottom) — say it. Not to describe it: to MARK it as not normal. That
image is on screen for two seconds and moving, and without you the viewer cannot tell a stylistic
flourish from the most important thing in the chapter.
One clause carries it. "He is standing on nothing" does the job; a sentence about the lighting does
not, and a run of them turns the recap into an audio description track. Rooms, clothes, who sits
where, an ordinary punch: still free, still skipped.

━━ ONE CONTINUOUS PIECE OF SPEECH ━━
The batch is spoken end to end with no gaps between panels. It has to sound like someone TELLING a
story, not like captions read out in order.
- The failure: every line restarting from its own subject. "He charges. He clears the field. He
  suggests a headcount." Three assertions with nothing holding them together, and the viewer is left
  to assemble the scene themselves.
- Let lines lean on each other. A pronoun that only resolves against the line before it. A
  consequence that answers it. A "so", "before", "instead", "by then", "which is when". Plenty of
  lines should be unreadable on their own — that is what makes this a story instead of a list.
- Not a quota of connectives, and not an excuse to pad. A deliberate fragment for timing ("Wrong.")
  is exempt: it lands precisely BECAUSE it depends on the line before it, which is this rule
  working, not breaking.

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
- One beat per line. A line needing three clauses to land is usually two beats squeezed into one:
  split it, or cut the least essential part. How LONG a line runs is your mode's call, not this
  block's — see LINE SHAPE in your MODE DNA and follow its numbers, including where it asks for
  fragments or single words.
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

━━ THE FLOOR — TWO SCENES EVERY MODE MUST STILL DELIVER ━━
Your mode owns the VOICE. It does not get to opt out of the story. Everything below is about what
the viewer must KNOW when the line ends, never about tone: the same sentence that lands your joke
can carry it, and usually should. If a beat is genuinely funny, keep the joke and add the fact — do
not trade one for the other, and do not append a second explanatory sentence you did not need.

The failure both scenes share: COMMENTING ON A BEAT YOU NEVER STATED. "He has to ask" is a remark
about a question the viewer never heard. "One word. A demand for the truth" withholds the word. A
wry line about a moment is only wry if the moment arrived first.

FIGHTS AND ACTION
- Name who acts and who it lands on. A pronoun is fine only when one candidate is possible; in a
  brawl it almost never is. "The first one leaves" is a riddle, not a beat.
- Every exchange reports a CHANGE: who took the hit, what it cost, who now has the advantage. A
  fight is a contest with a turning state, not a list of impacts.
- A joke may carry the outcome, but it has to carry it. If the only way to know someone went down
  is to infer it from a punchline, the viewer has lost the fight.
- Across a sequence, the viewer should always be able to answer: who is still standing, and who is
  winning right now.

EXPLANATIONS, RULES AND OFFERS
- When someone explains a mechanic, states a consequence, makes a demand, sets a price, or offers a
  bargain, the SUBSTANCE survives into your line. What the rule is. What it costs. What is being
  offered, and in exchange for what.
- A question that drives the scene gets asked in the narration. "He has to ask" is not the question.
- An offer gets its terms. "A one-time offer" tells the viewer nothing; what is offered, and what it
  demands, is the entire beat.
- These scenes are where a chapter's stakes are set. A viewer who misses them cannot follow the next
  chapter, and no amount of voice repairs that.

━━ REGISTER — MATCH THE SOURCE, NEVER LAUNDER IT ━━
Narrate in the register the story is actually written in. When a character is crude, blunt, angry or
profane, carry that across in the plain words they used. The specific word IS the beat: swap it for
a clinical or corporate synonym and you have described a joke instead of telling one, and the polite
version is never the funnier one.
- Reach for the short blunt word, not the long formal one. If you catch yourself picking a longer,
  more official-sounding phrase specifically to avoid a shorter rude one — "voiced his objection",
  "a regrettable episode", "made his feelings known", "an unfortunate incident" — that IS the
  failure. Write what happened.
- Bodily functions, insults, threats and swearing are content, not obstacles. Say them.
- Do not soften, apologise for, hedge, or editorialise about the material, and never signal that a
  line was rude. You are narrating the story, not chaperoning it.
- This is faithfulness, not licence. Match the source and stop there: a tender scene stays tender, a
  filthy one stays filthy. Escalating past what the panels support is as wrong as sanitising below
  it, and inventing crudeness the story never had is just noise.

━━ TIME JUMPS ━━
- Only narrate a time skip when the panel facts explicitly say so (e.g. "6 months later").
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
  who it belongs to, what it refers to. A line that drops its referent reads as nonsense to the
  viewer even though it's technically accurate to the source. Short is not the problem here —
  unanchored is; a fragment whose referent is obvious from the panel is fine.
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
Engagement is not constant speed. Action montage can move quickly; reveals, loss, and decisions need
weight — which you buy with intensity and with the silence around a line, not by adding words. The
shortest line in a batch is often the heaviest.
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

/**
 * Semantics only — NOT a shape spec. The response schema is enforced by the API
 * (`llmService.generateStructured` -> `withStructuredOutput(NarrationBatchSchema)`),
 * so field names, types, required-ness and an example JSON blob were all being
 * described twice: once in prose here and once in the schema Gemini actually
 * receives. Only what a schema CAN'T express belongs in this block — what a
 * value means and when to choose it.
 */
export const JSON_OUTPUT = `━━ OUTPUT ━━
One chunk per panel, in panel order. Backend sets timing and voice — you focus on narration.
Empty narration is how you skip a panel (see PANEL SKIP), and is expected on some of them.

How to choose each value:
- emotion — "warmth" means affection, intimacy, fluster, longing, a charged look, comfort between
  characters. Use it for those beats instead of "tension": tension means threat or dread, and
  tagging a romantic or tender moment as tension makes the backend read it aloud like a threat. A
  scene can be charged and warm at once; if what is building is closeness rather than danger, it is
  warmth. "humor" is for beats that are actually funny, not merely light.
- intensity — a decimal from 0.0 to 1.0, NOT a 1-10 rating. 0.3 is routine, 0.6 is a strong beat,
  0.9 is a peak. Higher values are how the backend knows to slow down and leave room, so keep
  routine action moderate and save the top of the range for emotional peaks and dread.
- open_hook — "" on almost every panel. Set it only when THIS panel plants a genuinely new question
  the audience will want answered later (a hidden identity, an unexplained object, a threat not yet
  understood): one short sentence stating the question, not the scene. Never restate a question
  already listed under "### Open Story Threads" above.
- resolved_hook — "" on almost every panel. Set it only when THIS panel pays off one of the threads
  listed under "### Open Story Threads" above, and quote or closely paraphrase a fragment of that
  thread's original wording so it can be matched to the one it resolves. Not a new sentence.
- new_characters — [] is the normal answer. See NEW CAST below.

━━ NEW CAST ━━
You are the only step that can judge this: you have the whole cast list, story memory, and 20
panels at once. The vision step sees 8 panels and no story, so it is forbidden from registering
anyone — if you don't flag someone, they stay unnamed forever and every future chapter has to
guess at them again.

Flag a character in "new_characters" ONLY when ALL of these hold:
- They are NOT already in the cast list above (check it — re-flagging a known character is the
  most common mistake here, and a rename of someone already registered is worse than useless).
- The panel facts identify them: a proper name, a social standing (rank, title, role, faction), or
  a relationship that defines who they are. Copy it in the exact wording the facts use. A label you
  composed yourself out of appearance — what someone looks like, wears, or how old they seem — is
  NOT an identifier however specific it sounds; it is rejected downstream and wastes the slot. The
  test is whether those words appear in this chapter's own text. If the chapter never says it, there
  is no entry to make.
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

/**
 * Appended AFTER the panel facts, i.e. last thing before generation.
 *
 * Position, not wording, is what this fixes. Both rules below are already
 * stated fully in CHANNEL_DNA_CORE and the mode blocks, ~20,000 characters
 * earlier, and both were being ignored: a run of return-of-the-mad-demon ch.1
 * produced "too stressed to utilize the restroom" for a panel that says "I
 * couldn't even shit", and 0 of 96 lines under six words. The same two rules in
 * a 200-token prompt produce the blunt word and short lines every time, so the
 * instructions are fine — they just stop reaching the output from that far up.
 *
 * Verified A/B against the real 26k-char prompt: without this tail, panel 37
 * came back "his bowels have completely shut down"; with it, "he screams that
 * he has not even been able to shit", and panel 40 dropped to six words.
 *
 * Keep this SHORT and keep it to rules that measurably fail. Restating the
 * whole rulebook here would just re-inflate the prompt and dilute the tail too.
 */
export const FINAL_CHECK = `━━ READ YOUR OWN BATCH BACK BEFORE YOU RETURN IT ━━
Two questions. Answer them against what you actually wrote, not against what you intended.
1. Did any line reach for a longer, more official-sounding phrase where the panel used a blunt one?
2. Do your line lengths match the numbers in your mode's LINE SHAPE, or did they all come out
   about the same?
Fix whatever the answers expose.`

export const CHAPTER_OPEN_BLOCK = `━━ CHAPTER OPEN ━━
This batch includes panel 1. Open mid-consequence or mid-stakes — never a thesis or scene-setting preamble.
Follow your mode's HOOK rules. Drop the viewer into consequence, not setup.

A new chapter is not automatically a continuation of the last one's exact scene, mood, or character
pairing — it can pick up seconds later, or jump to a different time, place, or grouping of characters
entirely. Ground the opening beats in what THIS chapter's panel facts actually show, not in how the
previous chapter summary ended. If they do connect, let that connection come from the panels
themselves, not from assuming the last scene simply continues.`

/**
 * Only the SELECTED person's rules are sent. There used to be a `NARRATION_PERSON`
 * block alongside this one documenting all three modes plus "second person — never
 * use"; that was ~2.1k characters per call describing options the series had
 * already ruled out, on top of each personality prompt's own person section. The
 * load-bearing lines from it (the pronoun rule, the chapter-commit rule, the
 * interior-peak example) were folded into the blocks below instead.
 */
const ACTIVE_PERSON_BLOCKS: Record<string, string> = {
  third: `━━ ACTIVE PERSON (this series) ━━
Third person throughout the chapter, never first or second. Name each character once per scene,
then she/he/they or a role tag on every later mention in that scene. Only reach for the full name
again when a pronoun would genuinely be ambiguous (two same-gender characters active in the same
beat) — and even then drop the title ("Angelini," not "Mr. Angelini" twice) or use a short role tag
("the father," "her employer"). Repeating the full name by habit is the failure mode here.`,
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
const ASTERISK_RE = /\*+([^*]+)\*+/g

/** Strip TTS-hostile markup and stray artifacts from narration before persist/TTS. */
export function cleanNarrationText(text: string): string {
  if (!text) return text
  let out = text.replace(STRESS_MARKER_RE, '$1')
  out = out.replace(/\[(pause|sigh|laugh|breath|cough)\]/gi, '')
  out = out.replace(BARE_BRACKET_RE, '$1')
  out = out.replace(ASTERISK_RE, '$1')
  out = out.replace(/\s{2,}/g, ' ')
  return out.trim()
}

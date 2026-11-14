import { z } from 'zod'

/**
 * The cast-resolution prompt: who are this chapter's face groups?
 *
 * Text-only by construction. The old version was handed ONE face crop and one
 * panel's narration and asked who it was — a question with no good answer, since
 * any name written in the panel lies outside a face box plus margin, and a
 * narrator holding a name always supplies one. The image lent false confidence;
 * that is where "Spiky-haired boy" and the three-women Martha came from.
 *
 * A group is many panels of one person, so the evidence is prose and the model
 * never sees a pixel.
 *
 * NO EXAMPLE ANSWERS. An earlier draft listed the descriptor names that had
 * reached the live registry — and three of them ("boss", "mum", "spiky-haired
 * boy") were the literal negative cases of the chapter it was measured on, so
 * the prompt was handing over that chapter's answer key. Rule 3 states the
 * CATEGORIES a name cannot be; `isDescriptor` enforces the same shapes in code,
 * where a chapter cannot leak into it.
 */
export const RESOLVE_GROUPS_SYSTEM = `You are naming the people in one chapter of a manga/webtoon, for a recap tool.

Face detection has already run. Each GROUP below is one person: every face in it was matched
by vector similarity, not by you. You are not deciding who is new or how many people there
are — only what the story CALLS each group, if anything.

Every group has a TAG, like #3. The panel text uses the same tag for the same person: vision
wrote "#3:" before their lines, and the narration wrote {#3|a description} where their name goes.
So a line spoken TO #3 ("Get up, Rhea") or a narration line about {#3} is direct evidence.
EXTRA TAGS are people the narrator tagged who have no face group (n1, n2…). Decide them too,
by the same rules — they only ever name text.

You decide every tag in ONE pass, against each other, because who is NOT someone is as
useful as who is.

## Rules

1. A group is ONE person. Decide what the story calls them.
2. Prefer a SOLO panel. With one face in the panel, the narration refers to that person
   unambiguously. Groups list their solo panels; weight those above the rest.
3. A name must be a PROPER NAME the story says out loud — what another character calls
   this person when speaking to or about them. None of the following is a name, however
   accurately it describes them:
     - what they look like: age, build, hair, clothing
     - what they do: a job, a rank, a role in the household or group
     - what someone shouts at them: a term of address or a family word
     - text read off a sign, a shop front, a poster or a product
   An introduction card or caption that names a figure IS a name: the comic is telling the reader who this is.
   When the panel text says a card or caption names #N ("a name card beside #3 reads Tertogan, Captain of the
   Sea Wolf Pirates"), that group is named — the name, not the title on the card.
   A title counts ONLY where the story uses it in place of a name, consistently, the way
   a name would be used. If the best you can say is what a group looks like or what they
   do, that is not a name and the answer is ignore.
4. If this person is already in KNOWN CAST, answer with THAT EXACT NAME — do not invent a
   variant, and do not avoid the name for fear of duplicating. Joining them up is handled
   for you; a nickname is recorded as another name for the same person.
5. CO-PRESENCE is the strongest signal you have. If a panel holds two groups, they are two
   different people; if one of them is confidently X, the other is not X. A name already
   placed on a face in the same panel is excluded for every other group there.
6. Few appearances and no name -> ignore. That is scenery.
7. IGNORE IS A CORRECT ANSWER, not a failure to decide. An unnamed group costs one
   re-run; a wrong name poisons every later chapter's matching. When the prose does not
   name someone, say so rather than reaching for the nearest available name.
8. ASK when the story DOES name this person but you cannot tell which name is theirs — two
   people addressed in one exchange, a name heard but not clearly aimed. Give 2-4 candidate
   names, most likely first, and a person will choose. Never ask about someone the story never
   names: that is ignore. Never ask when you are sure: that is name.

Return one decision per tag. EVERY tag must appear exactly once, groups and extra tags, including
the ones you are ignoring — omitted tags make the response invalid.`

/**
 * Last in the user message, after the data: the one rule a truncated answer breaks, restated where rules are
 * followed (plan 33: a rule stated only before a long block is the one that goes missing).
 */
export const RESOLVE_GROUPS_TAIL = `Before you answer: every tag in the chapter above (groups and extra tags) has exactly one decision, including the ones you ignore.`

/** The call's two messages: the rules as `system`, the chapter as tagged data, the tail last. */
export function buildResolveGroupsPrompt(state: unknown): { system: string; user: string } {
  return {
    system: RESOLVE_GROUPS_SYSTEM,
    user: `<chapter>\n${JSON.stringify(state, null, 1)}\n</chapter>\n\n${RESOLVE_GROUPS_TAIL}`,
  }
}

export const ResolveGroupsSchema = z.object({
  decisions: z.array(
    z.object({
      /** The group's or extra tag's tag: `#3`, `n1`. */
      tag: z.string(),
      /**
       * `name` this person, `ignore` them, or `ask` a person to choose between candidates.
       *
       * `ask` is the third value since name tags (docs/plans/desktop/18): a question costs a person one
       * click, which is cheaper than a wrong name and better than dropping a name the story does say.
       * Abstention is a real decision the model makes,
       * and it needs somewhere structural to put it — dropping the field
       * entirely did not stop it abstaining, it just made it write the word
       * "IGNORE" into `name`, and a character called "IGNORE," was enrolled.
       *
       * But attach-vs-create is NOT its decision. Whether a name is already
       * enrolled is a fact about the registry, which the code reads via
       * `findByNameOrAlias`; the model only sees a list and gets it wrong.
       * Asked for it against an empty registry it said "attach" for every
       * name and every one was rejected.
       */
      action: z.enum(['name', 'ignore', 'ask']),
      /** Required when action is `name`. */
      name: z.string().default(''),
      /** Required when action is `ask`: 2-4 names, most likely first. */
      candidates: z.array(z.string()).default([]),
      /** One line: appearance and role. Only used when the member is new. */
      description: z.string().default(''),
      /** Why — the panel or line the name came from. Kept for diagnosis. */
      evidence: z.string().default(''),
    }),
  ),
})

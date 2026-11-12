/**
 * What survives of the cast prompts: the guard on what may become an identity.
 *
 * The two model calls that used to live beside it — name a face from one crop,
 * and confirm two crops match — are gone. Naming now runs
 * on GROUPS and is text-only (see features/cast/faceGroups.ts).
 */

/**
 * True when a "name" is really a description, and must not become an identity.
 *
 * The prompt forbids these, but a prompt is not an enforcement mechanism and
 * this loop is self-reinforcing: a descriptor that gets enrolled is fed back as
 * a known character on every later call, which teaches the model that
 * descriptors are acceptable answers. `NPC`, `Older man`, `Older woman`,
 * `Spiky-haired boy`, `Man in yellow jacket` and
 * `Officer of Shining Light Demonic Cult` all reached the live registry that
 * way — the old prompt explicitly invited "an unambiguous title/role".
 *
 * Deliberately conservative: it only rejects shapes a real name never has, so a
 * genuine name is never blocked. A missed descriptor is caught by the merge
 * pass; a blocked real name would be invisible.
 */
export function isDescriptor(name: string): boolean {
  const n = name
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, '')
  if (!n) return true
  // "the doctor", "a man in a yellow jacket", "an older woman"
  if (/^(the|a|an)\s/.test(n)) return true
  // Bare role/appearance nouns, alone or as the head of a phrase.
  if (
    /^(npc|unknown|unnamed|stranger|narrator|nobody|someone|guard|doctor|nurse|officer|soldier|servant|maid|butler|driver|boy|girl|man|woman|kid|child|boss|teacher|student|waiter|guy|lady|person|people|crowd|background)\b/.test(
      n,
    )
  )
    return true
  // The model narrating its verdict into the name field. Observed for real: a
  // cast member called "IGNORE," reached the registry this way.
  if (/^(ignore|skip|none|n\/a|null|nil|scenery|unclear|uncertain)\b/.test(n)) return true
  // "older man", "spiky-haired boy", "man in yellow jacket" — an adjective or
  // possessive phrase whose head is one of those nouns.
  if (/\b(man|woman|boy|girl|kid|child|guy|lady|person|figure|face|character)$/.test(n)) return true
  // A preposition between words ("woman in red"), never a name syllable ("Lee In-ho").
  if (/(^|\s)(in|with|wearing|holding|from)\s/.test(n)) return true
  return false
}

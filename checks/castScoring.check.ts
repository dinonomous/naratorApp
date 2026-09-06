/**
 * The identity triage. Every constant here came out of a leave-one-out sweep
 * over the enrolled references (59 known / 61 unknown cases), and the thing
 * most likely to go wrong later is someone "simplifying" it back to a gap rule,
 * so the distinction is asserted rather than only commented.
 *
 * The question this answers — "is this face anybody I know?" — is NOT the
 * question matchAgainstGallery answers — "which of my members is it?". Measured:
 * absolute score 76% on the first question, runner-up gap 69%, and the ratio of
 * consecutive gaps 53% (chance). A stranger still ranks somebody first; that
 * ordering carries no identity information.
 */
import assert from 'node:assert/strict'
import { isDescriptor } from '../main/features/cast/prompts'
import {
  EXISTING_MIN_SCORE,
  NEW_MAX_SCORE,
  matchAgainstGallery,
  triageFace,
  l2Normalize,
  type GalleryEntry,
} from '../main/features/cast/faceVector'

const MIN_GAP = 0.15

// --- the three outcomes ----------------------------------------------------

// Confident: clearly closest AND clearly similar in absolute terms.
assert.equal(triageFace(0.6, 0.3, MIN_GAP), 'existing')

// A stranger: resembles nobody, however the ranking happened to order them.
assert.equal(triageFace(0.1, 0.3, MIN_GAP), 'new')

// The band that exists because no vector rule was safe enough to act on.
assert.equal(triageFace(0.4, 0.3, MIN_GAP), 'defer')
assert.equal(triageFace(0.6, 0.05, MIN_GAP), 'defer')

// --- the failure this ordering prevents ------------------------------------

// A BIG GAP MUST NOT BE ENOUGH ON ITS OWN. This is the exact case that makes a
// stranger get merged into an existing member and permanently poison their
// centroid: nothing else in the gallery is close either, so the gap is wide,
// but the top score is low and the face is nobody's.
assert.equal(triageFace(0.2, 0.9, MIN_GAP), 'new', 'a wide gap on a low score must not merge')

// Symmetrically, a high score with no separation is ambiguous, not new: the
// face plausibly IS someone here, we just cannot say who.
assert.equal(triageFace(0.7, 0.01, MIN_GAP), 'defer', 'high score with no gap is ambiguous, not new')

// The two rules must not overlap — a face can never be both.
for (let s = 0; s <= 1.0001; s += 0.02) {
  for (const g of [0, 0.1, 0.15, 0.5, 0.9]) {
    const t = triageFace(s, g, MIN_GAP)
    if (t === 'existing') assert.ok(s >= EXISTING_MIN_SCORE && g >= MIN_GAP)
    if (t === 'new') assert.ok(s < NEW_MAX_SCORE)
  }
}
assert.ok(NEW_MAX_SCORE < EXISTING_MIN_SCORE, 'the defer band must not be empty')

// --- matchAgainstGallery now exposes the third score -----------------------

const unit = (v: number[]) => l2Normalize(Float32Array.from(v))
const entries: GalleryEntry[] = [
  { name: 'a', centroid: unit([1, 0, 0]) },
  { name: 'b', centroid: unit([0, 1, 0]) },
  { name: 'c', centroid: unit([0, 0, 1]) },
]
const mean = Float32Array.from([0, 0, 0]) // centring is a no-op, keeps the geometry readable

const m = matchAgainstGallery(unit([1, 0.2, 0.05]), entries, mean, MIN_GAP)
assert.equal(m.best, 'a')
assert.equal(m.runnerUp, 'b')
assert.ok(m.third !== null && m.third < m.score, 'third must rank below the top')
assert.ok(m.gap > 0)

// Two entries have no third — the field must be null, never silently 0, which
// would read as a real score to anything comparing against it.
const two = matchAgainstGallery(unit([1, 0.2, 0]), entries.slice(0, 2), mean, MIN_GAP)
assert.equal(two.third, null, 'a two-entry gallery has no third score')

// The existing contract still holds: a gallery of one cannot form a gap.
assert.throws(() => matchAgainstGallery(unit([1, 0, 0]), entries.slice(0, 1), mean, MIN_GAP))

// --- descriptor guard ------------------------------------------------------

// Every one of these actually reached the live registry as a "character" and
// then competed for faces, because the old prompt invited "an unambiguous
// title/role". A prompt rule alone cannot hold: an enrolled descriptor is fed
// back as a known character on the next call and teaches the model it is fine.
for (const bad of [
  'NPC', 'Older man', 'Older woman', 'Spiky-haired boy', 'Man in yellow jacket',
  'The doctor', 'the Doctor', 'A man', 'an older woman', 'Officer of Shining Light Demonic Cult',
  'Doctor', 'guard', 'Unknown', 'unnamed', 'stranger', 'Narrator',
  'boy with glasses', 'woman in red', 'man holding a knife', 'girl', 'The Boss',
  '', '   ',
])
  assert.equal(isDescriptor(bad), true, `descriptor slipped through: "${bad}"`)

// Real names must never be blocked — a rejected real name is invisible, whereas
// a missed descriptor is caught later by the merge pass. So the guard is
// deliberately conservative and these are the regression cases for it.
for (const good of [
  'Davina', 'Mickey', 'Michael', 'Mr. Angelini', 'Raphael Angelini', 'Jaha Lee',
  'Niccolo', 'Nico', 'Valentine', 'Val', 'Adam', 'Wiz', 'Bremerton', 'Cassiel',
  "D'Artagnan", 'Jean-Luc', 'Yun-Ho',
])
  assert.equal(isDescriptor(good), false, `real name wrongly rejected: "${good}"`)

console.log('castScoring.check.ts OK')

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
import { isDescriptor } from '../../main/features/cast/prompts'
import {
  EXISTING_MIN_SCORE,
  NEW_MAX_SCORE,
  matchAgainstGallery,
  triageFace,
  l2Normalize,
  admissibleRefs,
  pickReferenceFaces,
  REFS_PER_IDENTITY,
  type GalleryEntry,
} from '../../main/features/cast/faceVector'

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

// ── reference selection ────────────────────────────────────────────────────
// Two failures guarded here. Four crops of the SAME shot enrolled as four
// references is one reference weighted four times, which drags the centroid
// onto a single angle. And picking by SIMILARITY concentrates the sample on the
// mode, when a centroid is an estimator of the identity's mean and therefore
// wants spread (the DEND-over-MDIST result).
{
  const v = (...xs: number[]) => new Float32Array(xs)
  const zero = v(0, 0, 0)
  const f = (id: number, panelId: number, e: Float32Array) => ({
    id,
    panelId,
    x1: 0,
    y1: 0,
    x2: 10,
    y2: 10,
    e,
  })
  const box = (x: ReturnType<typeof f>) => x
  const vec = (x: ReturnType<typeof f>) => x.e

  // Same panel four times -> one reference, however many faces it holds.
  const sameShot = [f(1, 7, v(1, 0, 0)), f(2, 7, v(0.99, 0.1, 0)), f(3, 7, v(1, 0.05, 0))]
  assert.equal(
    pickReferenceFaces(sameShot, box, vec, zero, 4).length,
    1,
    'one panel can only contribute one reference',
  )

  // Spread across panels: the medoid first, then the most DIFFERENT each time.
  // 1 sits between 2 and 3; 4 and 5 are orthogonal to all three, and to each
  // other, so neither can lend 2 or 3 the extra similarity that would make one
  // of THEM the medoid.
  const spread = [
    f(1, 1, v(1, 0, 0)),
    f(2, 2, v(0.98, 0.2, 0)),
    f(3, 3, v(0.98, -0.2, 0)),
    f(4, 4, v(0, 0, 1)),
    f(5, 5, v(0, 0, -1)),
  ]
  const picked = pickReferenceFaces(spread, box, vec, zero, 4)
  assert.equal(picked.length, 4, 'capped at the requested count')
  assert.equal(picked[0].id, 1, 'the medoid leads — the most typical face')
  assert.ok(
    picked.some((p) => p.id === 4) && picked.some((p) => p.id === 5),
    'the far-away angles are taken before the near-duplicates of the medoid',
  )
  assert.equal(
    new Set(picked.map((p) => p.panelId)).size,
    picked.length,
    'every reference comes from a different panel',
  )

  // A topped-up member asks for 0 more; it must not silently write one.
  assert.deepEqual(pickReferenceFaces(spread, box, vec, zero, 0), [], 'limit 0 selects nothing')
  assert.ok(REFS_PER_IDENTITY >= 3, 'the sweep needs 3+ refs per member to be reliable')
}

// ── reference admission ────────────────────────────────────────────────────
// The failure this guards, observed on morgana-and-oz #1: a DIFFERENT witch
// pulled into Martha's cluster and stored as 2 of her 4 references.
//
// The old guard was an absolute cosine floor (REF_MIN_SIM = 0.62). Measured on
// the hand-labelled chapter it admitted ONE of Morgana's 17 faces — within one
// identity, similarity to its own medoid runs 1.00 down to -0.08. No fixed
// floor can separate "same person, other angle" from "different person" across
// that range, so admission is RELATIVE: closer to me than to any rival.
{
  const v = (...xs: number[]) => new Float32Array(xs)
  const zero = v(0, 0, 0)
  const mine = v(1, 0, 0)
  const rival = v(0, 1, 0)
  const items = [
    { id: 'typical', e: v(1, 0, 0) },      // squarely mine
    { id: 'profile', e: v(0.7, 0.3, 0) },  // mine, different angle — LOW absolute sim
    { id: 'theirs', e: v(0.3, 0.9, 0) },   // leans to the rival
    { id: 'novector', e: null },
  ]
  const kept = admissibleRefs(items, (i) => i.e, mine, [rival], zero).map((i) => i.id)

  assert.ok(kept.includes('typical'), 'a squarely-mine face is admitted')
  assert.ok(
    kept.includes('profile'),
    'a low-similarity face that is still closer to ME than to a rival is admitted — ' +
      'the case the absolute floor threw away',
  )
  assert.ok(!kept.includes('theirs'), 'a face closer to a rival is rejected')
  assert.ok(!kept.includes('novector'), 'a face with no vector cannot be judged, so it is dropped')

  // No rivals means nothing can be excluded — a one-member gallery has no
  // second opinion to offer, and rejecting on no evidence would starve it.
  assert.equal(
    admissibleRefs(items, (i) => i.e, mine, [], zero).length,
    3,
    'with no rivals every face with a vector is admitted',
  )
}

console.log('castScoring.check.ts: all assertions passed')

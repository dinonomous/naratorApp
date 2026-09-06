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
  coherentRefs,
  pickReferenceFaces,
  REF_MIN_SIM,
  REFS_PER_IDENTITY,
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

// ── reference selection ────────────────────────────────────────────────────
// The failure this guards: four crops of the SAME shot enrolled as four
// references. That is one reference weighted four times, and it drags the
// member's centroid onto a single angle — the opposite of what enrolling
// several is for.
{
  const f = (id: number, panelId: number, size: number) => ({
    id,
    panelId,
    x1: 0,
    y1: 0,
    x2: size,
    y2: size,
  })
  const box = (x: ReturnType<typeof f>) => x

  // Same panel four times -> one reference, the biggest.
  const sameShot = [f(1, 7, 40), f(2, 7, 90), f(3, 7, 55), f(4, 7, 20)]
  const fromOneShot = pickReferenceFaces(sameShot, box, 4)
  assert.equal(fromOneShot.length, 1, 'one panel can only contribute one reference')
  assert.equal(fromOneShot[0].id, 2, 'and it is the largest box in that panel')

  // Spread across panels -> capped at the limit, largest first.
  const spread = [f(1, 1, 30), f(2, 2, 80), f(3, 3, 50), f(4, 4, 70), f(5, 5, 60)]
  const picked = pickReferenceFaces(spread, box, REFS_PER_IDENTITY)
  assert.equal(picked.length, REFS_PER_IDENTITY, 'capped at the target ref count')
  assert.deepEqual(picked.map((p) => p.id), [2, 4, 5, 3], 'largest box first')
  assert.equal(
    new Set(picked.map((p) => p.panelId)).size,
    picked.length,
    'every reference comes from a different panel',
  )

  // Mixed: the big face in an already-used panel loses to a smaller new panel.
  const mixed = [f(1, 1, 100), f(2, 1, 95), f(3, 2, 10)]
  assert.deepEqual(
    pickReferenceFaces(mixed, box, 4).map((p) => p.id),
    [1, 3],
    'a second face from a used panel is skipped even when it is larger',
  )

  // A topped-up member asks for 0 more; it must not silently write one.
  assert.deepEqual(pickReferenceFaces(spread, box, 0), [], 'limit 0 selects nothing')
  assert.ok(REFS_PER_IDENTITY >= 3, 'the sweep needs 3+ refs per member to be reliable')
}

// ── reference coherence ────────────────────────────────────────────────────
// The failure this guards, observed for real on morgana-and-oz #1: clustering
// admits a face at 0.5 similarity, which pulled a DIFFERENT witch into Martha's
// cluster and stored her as 2 of Martha's 4 references. Cluster membership is a
// per-chapter naming decision; a reference defines the centroid forever.
{
  const v = (...xs: number[]) => new Float32Array(xs)
  const zero = v(0, 0, 0)
  const rep = v(1, 0, 0)
  const items = [
    { id: 'rep', e: v(1, 0, 0) },          // 1.000 — the representative itself
    { id: 'close', e: v(0.9, 0.44, 0) },   // ~0.90 — same person, other angle
    { id: 'mid', e: v(0.7, 0.71, 0) },     // ~0.70 — still admitted
    { id: 'martha-blonde', e: v(0.54, 0.84, 0) }, // ~0.54 — the observed failure
    { id: 'unrelated', e: v(0, 1, 0) },    // 0.00
    { id: 'novector', e: null },
  ]
  const kept = coherentRefs(items, (i) => i.e, rep, zero).map((i) => i.id)

  assert.ok(kept.includes('rep'), 'the representative is always coherent with itself')
  assert.ok(kept.includes('close'), 'a genuinely similar face is kept')
  assert.ok(
    !kept.includes('martha-blonde'),
    'a 0.54 face is REJECTED — that is the measured over-merge that poisoned Martha',
  )
  assert.ok(!kept.includes('unrelated'), 'an unrelated face is rejected')
  assert.ok(!kept.includes('novector'), 'a face with no vector cannot be judged, so it is dropped')

  // The whole point of the constant: stricter than cluster membership (0.5).
  assert.ok(REF_MIN_SIM > 0.5, 'reference admission must be stricter than clustering')
  assert.ok(REF_MIN_SIM < 0.649, 'and must still admit the measured correct refs (Mordecai 0.649)')

  // Composed the way castVerify composes them: coherence first, then one/panel.
  const picked = pickReferenceFaces(
    coherentRefs(items, (i) => i.e, rep, zero),
    (_i, ) => ({ panelId: Math.random(), x1: 0, y1: 0, x2: 10, y2: 10 }),
    REFS_PER_IDENTITY,
  )
  assert.ok(picked.length <= REFS_PER_IDENTITY, 'still capped after filtering')
  assert.ok(picked.length > 0, 'filtering must not empty a legitimate cluster')
}

console.log('castScoring.check.ts: all assertions passed')

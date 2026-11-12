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
  matchCentred,
  centroidWithScale,
  leaningRefs,
  knnVote,
  rankMembers,
  KNN_MIN_SHARE,
  passesChapterCheck,
  withHubScores,
  consensusName,
  type PoolFace,
  centreVector,
  meanVector,
  cosineSim,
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
  'NPC',
  'Older man',
  'Older woman',
  'Spiky-haired boy',
  'Man in yellow jacket',
  'The doctor',
  'the Doctor',
  'A man',
  'an older woman',
  'Officer of Shining Light Demonic Cult',
  'Doctor',
  'guard',
  'Unknown',
  'unnamed',
  'stranger',
  'Narrator',
  'boy with glasses',
  'woman in red',
  'man holding a knife',
  'girl',
  'The Boss',
  '',
  '   ',
])
  assert.equal(isDescriptor(bad), true, `descriptor slipped through: "${bad}"`)

// Real names must never be blocked — a rejected real name is invisible, whereas
// a missed descriptor is caught later by the merge pass. So the guard is
// deliberately conservative and these are the regression cases for it.
for (const good of [
  'Davina',
  'Mickey',
  'Michael',
  'Mr. Angelini',
  'Raphael Angelini',
  'Jaha Lee',
  'Niccolo',
  'Nico',
  'Valentine',
  'Val',
  'Adam',
  'Wiz',
  'Bremerton',
  'Cassiel',
  "D'Artagnan",
  'Jean-Luc',
  'Yun-Ho',
  'Lee In-ho',
  'Kim In-su',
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
  assert.equal(pickReferenceFaces(sameShot, box, vec, zero, 4).length, 1, 'one panel can only contribute one reference')

  // Spread across panels: the medoid first, then the most DIFFERENT each time.
  // 1 sits between 2 and 3; 4 and 5 are orthogonal to all three, and to each
  // other, so neither can lend 2 or 3 the extra similarity that would make one
  // of THEM the medoid.
  const spread = [f(1, 1, v(1, 0, 0)), f(2, 2, v(0.98, 0.2, 0)), f(3, 3, v(0.98, -0.2, 0)), f(4, 4, v(0, 0, 1)), f(5, 5, v(0, 0, -1))]
  const picked = pickReferenceFaces(spread, box, vec, zero, 4)
  assert.equal(picked.length, 4, 'capped at the requested count')
  assert.equal(picked[0].id, 1, 'the medoid leads — the most typical face')
  assert.ok(
    picked.some((p) => p.id === 4) && picked.some((p) => p.id === 5),
    'the far-away angles are taken before the near-duplicates of the medoid',
  )
  assert.equal(new Set(picked.map((p) => p.panelId)).size, picked.length, 'every reference comes from a different panel')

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
    { id: 'typical', e: v(1, 0, 0) }, // squarely mine
    { id: 'profile', e: v(0.7, 0.3, 0) }, // mine, different angle — LOW absolute sim
    { id: 'theirs', e: v(0.3, 0.9, 0) }, // leans to the rival
    { id: 'novector', e: null },
  ]
  const kept = admissibleRefs(items, (i) => i.e, mine, [rival], zero).map((i) => i.id)

  assert.ok(kept.includes('typical'), 'a squarely-mine face is admitted')
  assert.ok(
    kept.includes('profile'),
    'a low-similarity face that is still closer to ME than to a rival is admitted — ' + 'the case the absolute floor threw away',
  )
  assert.ok(!kept.includes('theirs'), 'a face closer to a rival is rejected')
  assert.ok(!kept.includes('novector'), 'a face with no vector cannot be judged, so it is dropped')

  // No rivals means nothing can be excluded — a one-member gallery has no
  // second opinion to offer, and rejecting on no evidence would starve it.
  assert.equal(admissibleRefs(items, (i) => i.e, mine, [], zero).length, 3, 'with no rivals every face with a vector is admitted')
}

// --- per-member score scale (cast_members.centroidScale) -------------------
//
// THE bug this feature had. Renormalizing a member's reference mean divides by
// its own length, and that length is sqrt((1 + (k-1)·rho)/k) — reference COUNT
// and spread, nothing about the face. So `cos(q, centroid)` is denominated in a
// different unit for every member, and both the ranking and the runner-up gap
// compare numbers that are not comparable.
//
// Measured on the live gallery: a perfect self-match was worth 0.865 to a
// 2-reference member and 0.458 to a 23-reference one. The 23-reference
// character ranked first on her own faces and abstained anyway; the
// 2-reference one claimed strangers. Delete the `/ e.scale` in `matchCentred`
// and this block fails.
{
  const dim = 64
  const zero = new Float32Array(dim)
  const basis = (i: number): Float32Array => {
    const v = new Float32Array(dim)
    v[i] = 1
    return v
  }
  /** Weighted blend of two vectors, renormalized. */
  const mixed = (a: Float32Array, b: Float32Array, weight: number): Float32Array => {
    const out = new Float32Array(a.length)
    for (let i = 0; i < a.length; i++) out[i] = a[i] + b[i] * weight
    return l2Normalize(out)
  }

  // VARIED: eight references spread around one direction — a character enrolled
  // from many angles, which is the GOOD gallery. TIGHT: two near-identical
  // crops of a single shot, which is the thin one.
  const varied = Array.from({ length: 8 }, (_, i) => mixed(basis(0), basis(4 + i), 1.5))
  const tightDir = mixed(basis(1), basis(0), 2)
  const tight = [mixed(tightDir, basis(40), 0.05), mixed(tightDir, basis(41), 0.05)]

  const variedC = centroidWithScale(varied, zero)
  const tightC = centroidWithScale(tight, zero)

  // The closed form, asserted rather than only commented: scale IS the average
  // similarity a member's own references have to their own centroid.
  for (const [refs, built] of [
    [varied, variedC],
    [tight, tightC],
  ] as const) {
    const selfSim = refs.reduce((sum, r) => sum + cosineSim(centreVector(r, zero), built.centroid), 0) / refs.length
    assert.ok(Math.abs(selfSim - built.scale) < 1e-5, `scale must equal the mean own-reference similarity (${selfSim} vs ${built.scale})`)
  }
  assert.ok(
    tightC.scale > variedC.scale + 0.3,
    'the thin 2-reference member sits on a far higher scale than the well-enrolled one — ' +
      'purely because it has fewer, more alike references. That is the whole problem.',
  )

  // A HELD-OUT ninth face of the varied member: same character, an angle no
  // reference covers. This is the davina case.
  const query = centreVector(mixed(basis(0), basis(12), 1.5), zero)
  const entries: GalleryEntry[] = [
    { name: 'varied', centroid: variedC.centroid, scale: variedC.scale },
    { name: 'tight', centroid: tightC.centroid, scale: tightC.scale },
  ]

  const raw = matchCentred(
    query,
    entries.map((e) => ({ name: e.name, centroid: e.centroid })),
    MIN_GAP,
  )
  assert.equal(raw.best, 'tight', 'uncalibrated, the WRONG member outranks the one the face belongs to')
  assert.equal(raw.name, null, 'and nothing is confident enough to name — the abstention that was reported')

  const calibrated = matchCentred(query, entries, MIN_GAP)
  assert.equal(calibrated.best, 'varied', 'calibrated, the member the face actually belongs to ranks first')
  assert.equal(calibrated.name, 'varied', 'and wins by enough to be named')
  assert.ok(calibrated.gap > raw.gap, 'calibration widens the decision margin rather than just shifting every score')
}

// --- leaningRefs: auditing an already-enrolled gallery ---------------------
//
// Nothing re-checked a stored reference, so a wrong tag stayed in the gallery
// forever — measured, 29 of 122 live references resemble a rival member more
// than their own. The leave-one-out part is the bit worth pinning: included in
// its own centroid, a poisoned reference pulls that centroid onto itself and
// hides, and the FEWER references a member has the more it hides. So the thin
// galleries that are easiest to poison would be the ones that report clean.
{
  const dim = 32
  const zero = new Float32Array(dim)
  const at = (i: number): Float32Array => {
    const v = new Float32Array(dim)
    v[i] = 1
    return v
  }
  const near = (i: number, j: number): Float32Array => {
    const v = new Float32Array(dim)
    v[i] = 1
    v[j] = 0.1
    return l2Normalize(v)
  }

  // Alice is enrolled from two of her own faces plus ONE crop of Bob.
  const aliceOwn = [near(0, 10), near(0, 11)]
  const poison = near(5, 12) // squarely Bob's direction
  const members = [
    { name: 'alice', refs: [...aliceOwn, poison] },
    { name: 'bob', refs: [near(5, 13), near(5, 14), near(5, 15)] },
  ]

  const flagged = leaningRefs(members, (r) => r, zero)
  assert.equal(flagged.length, 1, 'exactly the planted reference is flagged')
  assert.equal(flagged[0].ref, poison, 'and it is the crop of Bob filed under Alice')
  assert.equal(flagged[0].member, 'alice')
  assert.equal(flagged[0].rival, 'bob')
  assert.ok(flagged[0].rivalScore > flagged[0].own, 'flagged means it leans to the rival, by score')

  // The leave-one-out case: a member with only TWO references, one of them
  // wrong. Half its centroid IS the poison, so a naive audit that left the
  // reference inside its own centroid would call it a fine match for itself.
  const thin = [
    { name: 'thin', refs: [near(0, 10), poison] },
    { name: 'bob', refs: [near(5, 13), near(5, 14), near(5, 15)] },
  ]
  const thinFlagged = leaningRefs(thin, (r) => r, zero)
  assert.ok(
    thinFlagged.some((f) => f.ref === poison),
    'a 2-reference member is audited against the OTHER reference alone, so its poison still shows',
  )

  // A member with one reference has nothing to be compared against and is
  // skipped rather than guessed at.
  assert.equal(
    leaningRefs(
      [
        { name: 'lonely', refs: [poison] },
        { name: 'bob', refs: [near(5, 13)] },
      ],
      (r) => r,
      zero,
    ).length,
    0,
    'a single-reference member cannot be audited',
  )

  // A clean gallery reports clean — the audit must not cry wolf on every
  // member that happens to have varied references.
  assert.equal(
    leaningRefs(
      [
        { name: 'alice', refs: aliceOwn },
        { name: 'bob', refs: [near(5, 13), near(5, 14)] },
      ],
      (r) => r,
      zero,
    ).length,
    0,
    'no false alarms on a clean gallery',
  )
}

// --- knnVote: naming from the nearest already-named faces -------------------
//
// Replaced the centroid as the first decision: on 126 hand-labelled faces it
// named 81% right against the centroid's 37%, at the same 0.8% wrong. These pin
// the parts that make it safe rather than merely eager.
{
  const dim = 16
  const at = (i: number, j = -1, w = 0): Float32Array => {
    const v = new Float32Array(dim)
    v[i] = 1
    if (j >= 0) v[j] = w
    return l2Normalize(v)
  }
  const many = (label: string | null, n: number, i: number): PoolFace[] =>
    Array.from({ length: n }, (_, k) => ({ label, v: at(i, 8 + (k % 8), 0.2) }))

  // A clear majority of near neighbours names the face.
  const davinaPool = [...many('davina', 9, 0), ...many('mikey', 6, 3)]
  const named = knnVote(at(0), davinaPool)!
  assert.equal(named.name, 'davina')
  assert.ok(named.share >= KNN_MIN_SHARE)

  // "Nobody" can win, and winning is an ABSTENTION — never a name. This is how
  // a person's "ignore this group" keeps strangers from being claimed.
  const sceneryPool = [...many(null, 9, 5), ...many('davina', 6, 0)]
  const scenery = knnVote(at(5), sceneryPool)!
  assert.equal(scenery.best, null, 'the ignored faces win the vote')
  assert.equal(scenery.name, null, 'and that names nobody')

  // A split vote abstains but still reports its leaning, for the UI's "(davina)".
  const split = [...many('davina', 5, 0), ...many('mikey', 5, 0)]
  const torn = knnVote(at(0), split)!
  assert.equal(torn.name, null, 'half and half is not a decision')
  assert.ok(torn.best === 'davina' || torn.best === 'mikey', 'the leaning is still reported')

  // Weighted by similarity: three faces that are nearly the query outvote seven
  // that merely sit in the same neighbourhood. Unweighted, seven would win.
  const close: PoolFace[] = Array.from({ length: 3 }, () => ({ label: 'mikey', v: at(0, 1, 0.01) }))
  const far: PoolFace[] = Array.from({ length: 7 }, () => ({ label: 'davina', v: at(1, 0, 0.2) }))
  const weighted = knnVote(at(0), [...close, ...far], 10, 0.5)!
  assert.equal(weighted.best, 'mikey', 'close neighbours outweigh distant ones')

  // A new series has no named faces: no vote at all, so the caller falls back
  // to the centroid instead of treating "no evidence" as "nobody".
  assert.equal(knnVote(at(0), []), null)

  // rankMembers, the tag picker's order: the nearest faces' votes first (mikey's three close faces outweigh
  // davina's seven far ones, as above), then members the neighbours never mention by calibrated centroid score,
  // whatever their name sorts as. "Nobody" faces never rank anyone.
  const entries: GalleryEntry[] = [
    { name: 'aaron', centroid: at(6), scale: 1 },
    { name: 'zed', centroid: at(0, 6, 0.5), scale: 1 },
    { name: 'mikey', centroid: at(3), scale: 1 },
  ]
  assert.deepEqual(
    rankMembers(at(0), entries, [...close, ...far, ...many(null, 4, 0)], 10),
    ['mikey', 'davina', 'zed', 'aaron'],
    'votes first, then the centroid; davina has no centroid but is still ranked by her vote',
  )
  assert.deepEqual(rankMembers(at(0), entries, []), ['zed', 'aaron', 'mikey'], 'a new series ranks by centroid alone')

  // Hub correction (CSLS): a face that sits close to everything stops winning on that alone. With cos 0.60
  // to a hub (hub 0.9) and 0.55 to a face that resembles nobody else (hub 0.1), the plain vote picks the hub.
  const cosTo0 = (c: number, j: number) => at(0, j, Math.sqrt(1 / (c * c) - 1))
  const hubFace: PoolFace = { label: 'alan', v: cosTo0(0.6, 1), hub: 0.9 }
  const rareFace: PoolFace = { label: 'newcomer', v: cosTo0(0.55, 2), hub: 0.1 }
  assert.equal(
    knnVote(
      at(0),
      [
        { ...hubFace, hub: undefined },
        { ...rareFace, hub: undefined },
      ],
      1,
      0.5,
    )!.name,
    'alan',
  )
  assert.equal(knnVote(at(0), [hubFace, rareFace], 1, 0.5)!.name, 'newcomer', 'ranked by 2·sim − hub')

  // withHubScores: crowded faces score higher than lonely ones, and a face's own chapter does not count.
  const crowd: PoolFace[] = Array.from({ length: 6 }, (_, k) => ({ label: 'alan', v: at(0, 9, 0.1 * k), chapter: k }))
  const lonely: PoolFace = { label: 'loria', v: at(5), chapter: 9 }
  const scored = withHubScores([...crowd, lonely])
  assert.ok(scored[0].hub! > scored[6].hub! + 0.5, 'a face like everyone is a hub; a face like no one is not')
  const sameChapter = withHubScores([
    { label: 'a', v: at(0), chapter: 1 },
    { label: 'b', v: at(0), chapter: 1 },
    { label: 'c', v: at(5), chapter: 2 },
  ])
  assert.ok(sameChapter[0].hub! < 0.5, 'its own chapter\'s near-copies are not "close to everything"')

  // The chapter check: a newcomer is far from the person the vote picked and close to its own chapter.
  const knownAlan: PoolFace[] = [{ label: 'alan', v: cosTo0(0.45, 3), chapter: 1 }]
  const newcomerMates = [cosTo0(0.9, 4), cosTo0(0.85, 5)]
  assert.equal(passesChapterCheck(at(0), 'alan', knownAlan, 19, newcomerMates), false, 'looks more like the chapter than like alan')
  const realAlan: PoolFace[] = [{ label: 'alan', v: cosTo0(0.8, 3), chapter: 1 }]
  assert.equal(passesChapterCheck(at(0), 'alan', realAlan, 19, newcomerMates), true, 'within CHAPTER_SLACK of the chapter')
  assert.equal(passesChapterCheck(at(0), 'alan', knownAlan, 19, []), true, 'no chapter-mates: nothing to compare')
  const onlyThisChapter: PoolFace[] = [{ label: 'alan', v: at(0), chapter: 19 }]
  assert.equal(
    passesChapterCheck(at(0), 'alan', onlyThisChapter, 19, newcomerMates),
    false,
    "this chapter's own (possibly wrong) names never vouch for it",
  )
}

// Consensus naming: the cluster's named faces vouch for its unnamed ones, but only as a clear majority of a
// cluster they make up at least half of — 2 named faces cannot label a crowd, and a split never names anyone.
{
  const A = 'alan'
  assert.equal(consensusName([A, A, A, null, null]), A, '3 of 5 named, all agree')
  assert.equal(consensusName([A, null]), null, 'one face is not a consensus')
  assert.equal(consensusName([A, A, null, null, null, null]), null, 'two named faces do not vouch for four strangers')
  assert.equal(consensusName([A, A, 'evan', 'evan', null]), null, 'a split names nobody')
  assert.equal(consensusName([A, A, A, 'evan', null]), A, '75% of the named agree')
  assert.equal(consensusName([A, A, 'evan', null]), null, '67% of the named is below the bar')
  assert.equal(consensusName([null, null]), null)
}

console.log('castScoring.check.ts: all assertions passed')

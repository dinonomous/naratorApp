/**
 * Scores every encoder by running the APP'S naming flow over the bench.
 *
 *   pnpm bench:run              -> every vectors/<encoder>.json, frozen bench
 *   pnpm bench:run --draft      -> same, on the review's PRE-FILLED labels (unverified; for checking the harness)
 *   pnpm bench:run ... --at=0.3,0.9,0.4  -> also every encoder at those fixed thresholds (gap, share, group)
 *
 * What "the app's flow" means here, because it is the whole point:
 *
 *  - The decision is production's own `decideName` (kNN over named faces ->
 *    calibrated centroid fallback), imported, not re-implemented. Each face is
 *    handed only its K nearest pool entries, which gives `knnVote` an identical
 *    answer at a fraction of the cost.
 *  - A chapter is run the way castId meets it in the pipeline: nothing in it
 *    is named yet, so the pool is every OTHER chapter's named faces plus the
 *    reference crops. Faces are named one by one, the leftovers grouped with
 *    production's `groupFaces` and named by their group mean, as
 *    `castIdentify.nameGroupsByVector` does.
 *  - NEW CHARACTERS: each supporting member in turn is removed from the
 *    gallery AND the pool, exactly as if never enrolled; their faces must come
 *    back unnamed. Leads are never rotated out — a lead is never new.
 *  - COLD START: the same chapters with no named faces at all (a new series),
 *    and Morgana, a different art style that only has its references.
 *  - FAIRNESS: CLIP's shipped thresholds were tuned for CLIP. Every encoder
 *    gets its own, tuned on DEV chapters and reported on TEST chapters, with
 *    CLIP-as-shipped as a reference row.
 *
 * Not simulated: castResolve, the LLM that names groups from narration. It is
 * text-only and identical for every encoder, so it cannot change the ranking.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  KNN_K,
  KNN_MIN_SHARE,
  centreVector,
  centroidWithScale,
  decideName,
  l2Normalize,
  meanVector,
  type GalleryEntry,
  type PoolFace,
} from '../../../main/features/cast/faceVector'
import { groupFaces } from '../../../main/features/cast/faceGroups'
import {
  BENCH_FILE,
  OUT_DIR,
  UNKNOWN_LABELS,
  VECTORS_DIR,
  readVectors,
  splitter,
  type BenchFace,
  type UniverseFace,
  type UniverseRef,
} from './common'

/** Stock CLIP's operating point in production (faceMatch.MIN_GAP, KNN_MIN_SHARE, CAST_GROUP_SIM); the fine-tuned encoder's is faceMatch.operatingPoint(). */
const SHIPPED = { minGap: 0.4, minShare: KNN_MIN_SHARE, groupSim: 0.4 }
/**
 * How the tuner trades outcomes, in percentage points. A wrong name on a cast
 * face poisons the pool, the gallery and the narration (x4). A stranger given
 * a cast name is a wrong name too, if on a face that matters less (x2). An
 * abstention costs nothing irreversible: grouping, castResolve or a person
 * picks it up.
 */
const WEIGHT = { wrong: 4, claimed: 2 }
const GRID = {
  minGap: [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4],
  minShare: [0.6, 0.7, 0.8, 0.9],
  groupSim: [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6],
}
const LEADS = new Set(['davina', 'mr. angelini', 'mikey', 'Morgana'])
const FAMILIES = [/angelini/i, /lavigne/i]

type Opts = { minGap: number; minShare: number; groupSim: number }
type Scenario = 'main' | 'cold' | `new:${string}`

// ── data ─────────────────────────────────────────────────────────────────────
const draft = process.argv.includes('--draft')
const encodersArg = process.argv.slice(2).filter((a) => !a.startsWith('--'))
/** `--max-chapter=39`: score only faces up to that chapter (plan 16: later Mafia chapters are not verified). */
const maxChapter = Number(process.argv.find((a) => a.startsWith('--max-chapter='))?.split('=')[1] ?? Infinity)
/** `--at=0.3,0.9,0.4`: also report every encoder on TEST at these fixed thresholds (minGap,minShare,groupSim). */
const atArg = process.argv
  .find((a) => a.startsWith('--at='))
  ?.slice(5)
  .split(',')
  .map(Number)
const AT: Opts | null = atArg ? { minGap: atArg[0], minShare: atArg[1], groupSim: atArg[2] } : null
const snap = JSON.parse(
  fs.readFileSync(draft || !fs.existsSync(BENCH_FILE) ? path.join(OUT_DIR, 'candidates.json') : BENCH_FILE, 'utf8'),
) as {
  faces: UniverseFace[]
  refs: UniverseRef[]
  bench?: BenchFace[]
  prefill?: Record<string, { label: string }>
  candidates?: string[]
}
if (!draft && !snap.bench) {
  console.error('No frozen bench yet. Review the faces, then `pnpm bench:freeze`, or run with --draft.')
  process.exit(1)
}
const splitOf = splitter(snap.faces)
const bench: BenchFace[] = (
  snap.bench ??
  snap
    .candidates!.filter((key) => snap.prefill![key])
    .map((key) => ({ key, label: snap.prefill![key].label, hardAngle: false, occluded: false, split: splitOf(key) }))
).filter((b) => Number(b.key.split('/')[1]) <= maxChapter)
const labelOf = new Map(bench.map((b) => [b.key, b]))
const faceByKey = new Map(snap.faces.map((f) => [f.key, f]))
const chapters = new Map<string, UniverseFace[]>()
for (const f of snap.faces) {
  const k = `${f.series}|${f.chapter}`
  ;(chapters.get(k) ?? chapters.set(k, []).get(k)!).push(f)
}

/** What a pool face votes for: its verified label if reviewed, else what the app had named it. */
function poolLabel(f: UniverseFace): string | null | undefined {
  const b = labelOf.get(f.key)
  if (b) {
    if (b.label === '__new__') return undefined // a real character nobody enrolled: unnamed in the app
    return UNKNOWN_LABELS.has(b.label) ? null : b.label
  }
  return f.dbName ?? (f.ignored ? null : undefined)
}

// ── one encoder ──────────────────────────────────────────────────────────────
interface Ctx {
  entries: GalleryEntry[]
  mean: Float32Array
  poolV: Float32Array[]
  poolL: (string | null)[]
  faces: { f: UniverseFace; v: Float32Array; q: Float32Array; top: PoolFace[] }[]
  groupTop: Map<string, PoolFace[]>
}

function evaluate(encoder: string, vectors: Map<string, Float32Array>) {
  const vec = (key: string) => {
    const v = vectors.get(key)
    if (!v) throw new Error(`${encoder}: no vector for ${key}`)
    return l2Normalize(v)
  }
  const ctxCache = new Map<string, Ctx>()

  /** Gallery + pool as the app would hold them when castId reaches this chapter. */
  function context(series: string, chapter: number, scenario: Scenario): Ctx {
    const id = `${series}|${chapter}|${scenario}`
    const hit = ctxCache.get(id)
    if (hit) return hit
    const out = scenario.startsWith('new:') ? scenario.slice(4) : null
    // A chapter's own references are enrolled only after it is resolved.
    const refs = snap.refs.filter((r) => r.series === series && r.member !== out && r.chapter !== chapter)
    // No references yet (a series' first chapter) means no gallery: production
    // names nothing and centres grouping on the chapter's own faces instead.
    const chapterFaces = chapters.get(`${series}|${chapter}`)!
    const mean = meanVector((refs.length ? refs.map((r) => r.key) : chapterFaces.map((f) => f.key)).map(vec))
    const byMember = new Map<string, Float32Array[]>()
    for (const r of refs) (byMember.get(r.member) ?? byMember.set(r.member, []).get(r.member)!).push(vec(r.key))
    const entries = [...byMember].map(([name, vs]) => {
      const { centroid, scale } = centroidWithScale(vs, mean)
      return { name, centroid, scale }
    })

    const poolV: Float32Array[] = []
    const poolL: (string | null)[] = []
    for (const r of refs) {
      poolV.push(centreVector(vec(r.key), mean))
      poolL.push(r.member)
    }
    if (scenario !== 'cold') {
      for (const f of snap.faces) {
        if (f.series !== series || f.chapter === chapter) continue
        const l = poolLabel(f)
        if (l === undefined || (out && l === out)) continue
        poolV.push(centreVector(vec(f.key), mean))
        poolL.push(l)
      }
    }
    const faces = chapterFaces.map((f) => {
      const v = vec(f.key)
      const q = centreVector(v, mean)
      return { f, v, q, top: topK(q, poolV, poolL) }
    })
    const ctx = { entries, mean, poolV, poolL, faces, groupTop: new Map() }
    ctxCache.set(id, ctx)
    return ctx
  }

  /** castId on one fresh chapter: per face, then the leftovers by group. */
  function simulate(ctx: Ctx, o: Opts): Map<string, string | null> {
    const names = new Map<string, string | null>()
    if (ctx.entries.length < 2) {
      for (const x of ctx.faces) names.set(x.f.key, null) // production: no usable gallery, nothing named
      return names
    }
    const decide = (q: Float32Array, top: PoolFace[]) => decideName(q, ctx.entries, top, { minGap: o.minGap, minShare: o.minShare }).name
    const unnamed: typeof ctx.faces = []
    for (const x of ctx.faces) {
      const n = decide(x.q, x.top)
      names.set(x.f.key, n)
      if (!n) unnamed.push(x)
    }
    for (const g of groupFaces(unnamed, (x) => x.v, ctx.mean, o.groupSim)) {
      const id = g.members
        .map((x) => x.f.key)
        .sort()
        .join('|')
      const q = l2Normalize(meanVector(g.members.map((x) => x.q)))
      let top = ctx.groupTop.get(id)
      if (!top) ctx.groupTop.set(id, (top = topK(q, ctx.poolV, ctx.poolL)))
      const n = decide(q, top)
      if (n) for (const x of g.members) names.set(x.f.key, n)
    }
    return names
  }

  /** Outcome counts for one split under one operating point. */
  function score(o: Opts, split: 'dev' | 'test') {
    const t = { known: 0, right: 0, wrong: 0, unknown: 0, claimed: 0, newFaces: 0, newClaimed: 0, coldKnown: 0, coldRight: 0, coldWrong: 0 }
    const confusions = new Map<string, number>()
    const slices = new Map<string, { n: number; right: number; wrong: number }>()
    // Naming is scored where a gallery can exist; Morgana's only chapter is
    // its own first chapter, so it has none and is scored on grouping instead.
    const mine = bench.filter((b) => b.split === split && b.key.startsWith('the-mafia-nanny-legacy/'))
    const chapterIds = [
      ...new Set(
        mine.map((b) => {
          const f = faceByKey.get(b.key)!
          return `${f.series}|${f.chapter}`
        }),
      ),
    ]

    for (const id of chapterIds) {
      const [series, ch] = id.split('|')
      const here = mine.filter((b) => {
        const f = faceByKey.get(b.key)!
        return `${f.series}|${f.chapter}` === id
      })
      // main: the pipeline meeting this chapter with the cast as it stands
      const main = simulate(context(series, Number(ch), 'main'), o)
      for (const b of here) {
        const got = main.get(b.key) ?? null
        if (UNKNOWN_LABELS.has(b.label)) {
          t.unknown++
          if (got) t.claimed++
          continue
        }
        t.known++
        if (got === b.label) t.right++
        else if (got) {
          t.wrong++
          confusions.set(`${b.label} -> ${got}`, (confusions.get(`${b.label} -> ${got}`) ?? 0) + 1)
        }
        for (const s of slicesOf(b)) {
          const e = slices.get(s) ?? slices.set(s, { n: 0, right: 0, wrong: 0 }).get(s)!
          e.n++
          if (got === b.label) e.right++
          else if (got) e.wrong++
        }
      }
      // new characters: each supporting member in turn was never enrolled
      for (const member of new Set(here.filter((b) => !UNKNOWN_LABELS.has(b.label) && !LEADS.has(b.label)).map((b) => b.label))) {
        const res = simulate(context(series, Number(ch), `new:${member}`), o)
        for (const b of here.filter((x) => x.label === member)) {
          t.newFaces++
          const got = res.get(b.key)
          if (got) {
            t.newClaimed++
            confusions.set(`NEW ${member} -> ${got}`, (confusions.get(`NEW ${member} -> ${got}`) ?? 0) + 1)
          }
        }
      }
      // cold start: a series with references and nothing named yet
      if (series === 'the-mafia-nanny-legacy') {
        const cold = simulate(context(series, Number(ch), 'cold'), o)
        for (const b of here.filter((x) => !UNKNOWN_LABELS.has(x.label))) {
          t.coldKnown++
          const got = cold.get(b.key)
          if (got === b.label) t.coldRight++
          else if (got) t.coldWrong++
        }
      }
    }
    const pct = (a: number, b: number) => (b ? (a / b) * 100 : 0)
    const right = pct(t.right, t.known)
    const wrong = pct(t.wrong, t.known)
    const claimed = pct(t.claimed + t.newClaimed, t.unknown + t.newFaces)
    return {
      t,
      right,
      wrong,
      abstain: 100 - right - wrong,
      unknownClaimed: pct(t.claimed, t.unknown),
      newClaimed: pct(t.newClaimed, t.newFaces),
      coldRight: pct(t.coldRight, t.coldKnown),
      coldWrong: pct(t.coldWrong, t.coldKnown),
      utility: right - WEIGHT.wrong * wrong - WEIGHT.claimed * claimed,
      confusions,
      slices,
    }
  }

  /**
   * Grouping quality — castId's whole job on a series' first chapters, and on
   * every face it cannot name: cluster the chapter's verified faces as if none
   * were named, then count pairs. A merge of two people costs a wrong name for
   * a whole group later; a split costs one more click.
   */
  function grouping(o: Opts, split: 'dev' | 'test', series: string) {
    let tp = 0
    let fp = 0
    let fn = 0
    let extrasMerged = 0
    const mine = bench.filter((b) => b.split === split && b.key.startsWith(series + '/'))
    for (const id of new Set(mine.map((b) => `${faceByKey.get(b.key)!.series}|${faceByKey.get(b.key)!.chapter}`))) {
      const [ser, ch] = id.split('|')
      const items = mine.filter((b) => `${faceByKey.get(b.key)!.series}|${faceByKey.get(b.key)!.chapter}` === id)
      const ctx = context(ser, Number(ch), 'main')
      const vOf = new Map(ctx.faces.map((x) => [x.f.key, x.v]))
      const groups = groupFaces(items, (b) => vOf.get(b.key)!, ctx.mean, o.groupSim)
      const groupOf = new Map<string, number>()
      groups.forEach((g, i) => g.members.forEach((b) => groupOf.set(b.key, i)))
      const known = items.filter((b) => !UNKNOWN_LABELS.has(b.label))
      for (let i = 0; i < known.length; i++)
        for (let j = i + 1; j < known.length; j++) {
          const same = known[i].label === known[j].label
          const together = groupOf.get(known[i].key) === groupOf.get(known[j].key)
          if (same && together) tp++
          else if (together) fp++
          else if (same) fn++
        }
      for (const g of groups) {
        const cast = g.members.some((b) => !UNKNOWN_LABELS.has(b.label))
        if (cast) extrasMerged += g.members.filter((b) => UNKNOWN_LABELS.has(b.label)).length
      }
    }
    const precision = tp + fp ? (tp / (tp + fp)) * 100 : 0
    const recall = tp + fn ? (tp / (tp + fn)) * 100 : 0
    return { precision, recall, f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0, extrasMerged }
  }

  // Tune on dev: thresholds first with production's grouping, then grouping.
  let best: Opts = { ...SHIPPED }
  let bestU = -Infinity
  for (const minGap of GRID.minGap)
    for (const minShare of GRID.minShare) {
      const o = { minGap, minShare, groupSim: SHIPPED.groupSim }
      const u = score(o, 'dev').utility
      if (u > bestU) [best, bestU] = [o, u]
    }
  for (const groupSim of GRID.groupSim) {
    const o = { ...best, groupSim }
    const u = score(o, 'dev').utility
    if (u > bestU) [best, bestU] = [o, u]
  }
  return {
    tuned: best,
    dev: score(best, 'dev'),
    test: score(best, 'test'),
    shippedTest: score(SHIPPED, 'test'),
    atTest: AT ? score(AT, 'test') : null,
    atGroup: AT ? grouping(AT, 'test', 'the-mafia-nanny-legacy') : null,
    groupTest: grouping(best, 'test', 'the-mafia-nanny-legacy'),
    groupMorgana: grouping(best, 'test', 'morgana-and-oz'),
    groupShipped: grouping(SHIPPED, 'test', 'the-mafia-nanny-legacy'),
    groupMorganaShipped: grouping(SHIPPED, 'test', 'morgana-and-oz'),
    groupBest: bestGrouping(),
  }

  /**
   * The encoder's grouping CEILING: the cut with the best dev F1 among those
   * that keep pair precision >= 90% (a merge names a whole group wrong later),
   * reported on test. The app uses one cut for both naming and grouping, so
   * this is not what would ship — it shows whether an encoder groups well at
   * all, which a cut tuned for naming can hide.
   */
  function bestGrouping() {
    let cut = SHIPPED.groupSim
    let f1 = -1
    for (const groupSim of [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6]) {
      const g = grouping({ ...best, groupSim }, 'dev', 'the-mafia-nanny-legacy')
      if (g.precision >= 90 && g.f1 > f1) [cut, f1] = [groupSim, g.f1]
    }
    return {
      cut,
      mafia: grouping({ ...best, groupSim: cut }, 'test', 'the-mafia-nanny-legacy'),
      morgana: grouping({ ...best, groupSim: cut }, 'test', 'morgana-and-oz'),
    }
  }
}

/** Top-K pool entries by cosine — every vector here is unit length, so a dot product. */
function topK(q: Float32Array, poolV: Float32Array[], poolL: (string | null)[]): PoolFace[] {
  const sims = new Float32Array(poolV.length)
  for (let i = 0; i < poolV.length; i++) {
    const p = poolV[i]
    let d = 0
    for (let j = 0; j < q.length; j++) d += q[j] * p[j]
    sims[i] = d
  }
  const idx = [...sims.keys()].sort((a, b) => sims[b] - sims[a]).slice(0, KNN_K)
  return idx.map((i) => ({ label: poolL[i], v: poolV[i] }))
}

function slicesOf(b: BenchFace): string[] {
  const f = faceByKey.get(b.key)!
  const s: string[] = []
  if (f.series === 'morgana-and-oz') s.push('other art style (Morgana, cold)')
  s.push(f.tags.facesInPanel === 1 ? 'solo panel' : 'crowded panel')
  if (f.tags.facesInPanel >= 3) s.push('3+ faces')
  if (f.tags.minSide < 96) s.push('small <96px')
  if (f.tags.truncated) s.push('truncated')
  if (f.tags.luma < 70) s.push('dark')
  if (f.tags.sat < 0.2) s.push('muted colour')
  if (f.chapter <= 22 && f.series !== 'morgana-and-oz') s.push('early chapters')
  if (f.chapter >= 35) s.push('late chapters')
  if (b.hardAngle) s.push('hard angle')
  if (b.occluded) s.push('occluded')
  if (FAMILIES.some((re) => re.test(b.label))) s.push('lookalike family')
  return s
}

// ── report ───────────────────────────────────────────────────────────────────
const files = fs
  .readdirSync(VECTORS_DIR)
  .filter((f) => f.endsWith('.json') && (encodersArg.length === 0 || encodersArg.includes(f.replace(/\.json$/, ''))))
const n = (x: number) => x.toFixed(1).padStart(5)
console.log(
  `${draft ? 'DRAFT (unverified pre-filled labels)' : 'FROZEN bench'} · ${bench.length} faces · ` +
    `dev ${bench.filter((b) => b.split === 'dev').length} / test ${bench.filter((b) => b.split === 'test').length}\n`,
)
const results = files.map((file) => {
  const name = file.replace(/\.json$/, '')
  const r = evaluate(name, readVectors(path.join(VECTORS_DIR, file)))
  return { name, ...r }
})

console.log('TEST split — each encoder at its own dev-tuned thresholds (higher utility = better in the app)')
console.log(
  'encoder        gap  share grp  | known right wrong abstain | strangers claimed | NEW chars claimed | cold-start right wrong | utility',
)
const row = (name: string, o: Opts, s: ReturnType<typeof evaluate>['test']) =>
  console.log(
    `${name.padEnd(14)} ${o.minGap.toFixed(2)} ${o.minShare.toFixed(1)}  ${o.groupSim.toFixed(2)} |      ${n(s.right)} ${n(s.wrong)} ${n(s.abstain)} |             ${n(s.unknownClaimed)} |             ${n(s.newClaimed)} |            ${n(s.coldRight)} ${n(s.coldWrong)} | ${n(s.utility)}`,
  )
for (const r of results) row(r.name, r.tuned, r.test)
const clip = results.find((r) => r.name === 'clip')
if (clip) row('clip shipped', SHIPPED, clip.shippedTest)
if (AT) for (const r of results) row(`${r.name} @at`, AT, r.atTest!)
if (AT)
  for (const r of results)
    console.log(`  ${r.name} @at grouping: precision ${n(r.atGroup!.precision)} recall ${n(r.atGroup!.recall)} F1 ${n(r.atGroup!.f1)}`)

console.log('\nGROUPING (first chapters of a series, and every face that cannot be named) — same-person pairs')
console.log('encoder        | Mafia TEST precision recall  F1  extras-in-cast-groups | Morgana (other art style) precision recall  F1')
const grow = (name: string, g: { precision: number; recall: number; f1: number; extrasMerged: number }, m: typeof g) =>
  console.log(
    `${name.padEnd(14)} |              ${n(g.precision)}  ${n(g.recall)} ${n(g.f1)}   ${String(g.extrasMerged).padStart(4)}              |                    ${n(m.precision)}  ${n(m.recall)} ${n(m.f1)}`,
  )
for (const r of results) grow(r.name, r.groupTest, r.groupMorgana)
if (clip) grow('clip shipped', clip.groupShipped, clip.groupMorganaShipped)
for (const r of results) grow(`${r.name} @${r.groupBest.cut}`, r.groupBest.mafia, r.groupBest.morgana)
console.log('  (@cut rows: the best grouping each encoder can do at >=90% dev precision — a ceiling, not the shipped cut)')

console.log('\nTEST counts: known / unknown (extras, new, non-faces) / rotated-new / cold faces')
for (const r of results) console.log(`  ${r.name}: ${r.test.t.known} / ${r.test.t.unknown} / ${r.test.t.newFaces} / ${r.test.t.coldKnown}`)

console.log('\nTEST slices — known faces named right% (wrong%)')
const sliceNames = [...new Set(results.flatMap((r) => [...r.test.slices.keys()]))].sort()
console.log(`${'slice'.padEnd(32)}${results.map((r) => r.name.padStart(16)).join('')}`)
for (const s of sliceNames) {
  console.log(
    `${(s + ` (n=${results[0].test.slices.get(s)?.n ?? 0})`).padEnd(32)}${results
      .map((r) => {
        const e = r.test.slices.get(s)
        return (e ? `${((e.right / e.n) * 100).toFixed(0)}% (${((e.wrong / e.n) * 100).toFixed(0)}%)` : '-').padStart(16)
      })
      .join('')}`,
  )
}
for (const r of results) {
  const top = [...r.test.confusions].sort((a, b) => b[1] - a[1]).slice(0, 8)
  console.log(`\n${r.name} — commonest mistakes on TEST: ${top.map(([k, c]) => `${k} ×${c}`).join(' · ') || 'none'}`)
}

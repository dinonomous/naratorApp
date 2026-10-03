#!/usr/bin/env node
// Does CCIP actually beat CLIP at telling THIS series' cast apart?
//
// Throwaway, read-only. Encodes the stored cast_member_refs with both encoders and
// runs the leave-one-out protocol every constant in main/features/cast/faceVector.ts
// was measured with:
//
//   KNOWN   — hold out one ref, keep its member (needs >=2 refs left). The correct
//             answer is that member's name.
//   UNKNOWN — hold out a whole member and rebuild the corpus mean without it. The
//             correct answer is an abstention: this face belongs to nobody.
//
// Rules scored side by side:
//   A/clip   today's rule on today's vectors — the baseline to beat
//   A/ccip   today's rule (centre -> centroid -> cosine -> MIN_GAP) on CCIP vectors
//   B/ccip   CCIP's metric model, min over a member's refs, absolute threshold
//   C/ccip   same, median over refs (min favours whoever has the most refs)
//   D/ccip   CCIP's metric model against a per-member mean feature, absolute threshold
//   E/ccip   D, plus a runner-up gap — absolute score rejects strangers, gap disambiguates
//
// OUTCOME (see ccip-eval.results.txt): CCIP did NOT beat CLIP here, on either the
// 150MB pruned model or the 383MB best one. At CLIP's shipping operating point
// (rule A, gap 0.15: 96.0% precision / 46.2% recall / 84.7% strangers rejected) the
// best CCIP configuration reaches 100% / 40.4% / 78.0% — a one-case difference on 52
// known faces, i.e. noise, and not worth a 150-383MB model plus a full re-embed.
//
// The off-distribution theory ("CCIP wants full character art, our crops are tight
// faces") was tested and is FALSE: CCIP separates these face crops (same-character
// median 0.114, different 0.303) at least as well as it separates the on-distribution
// Arknights character art it was validated against (0.114 / 0.243).
//
// What the run DID find is the reference-count effect at the bottom of the report:
// members with 5+ references are recognised ~60-70% of the time, members with 2-4
// references ~21% — the same pattern under both encoders. The gallery is the
// bottleneck, not the model.
//
// Models are not kept in the repo (extraResources would package them). To re-run:
//   B=https://huggingface.co/deepghs/ccip_onnx/resolve/main/ccip-caformer-24-randaug-pruned
//   mkdir -p resources/models/ccip
//   for f in model_feat.onnx model_metrics.onnx metrics.json; do curl -L -o resources/models/ccip/$f "$B/$f"; done
//
// Usage: node tools/scripts/ccip-eval.mjs ["<userData dir>"]
import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'
import Database from 'better-sqlite3'
import sharp from 'sharp'
import * as ort from 'onnxruntime-node'

const USER_DATA = process.argv[2] || path.join(os.homedir(), '.config', 'my-nextron-app (development)')
const MODELS = path.join(process.cwd(), 'resources', 'models')
// Which CCIP variant to score. `ccip` is the default pruned model, `ccip-b36` the larger one.
const CCIP_DIR = process.env.CCIP_DIR || 'ccip'
const MIN_GAP = 0.15 // faceMatch.ts

// CLIP's constants. CCIP uses the same mean/std with a different size and a plain
// squash instead of shortest-edge + centre-crop (imgutils/metrics/ccip.py).
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

// ---------- data -------------------------------------------------------------

function loadRefs() {
  const db = new Database(path.join(USER_DATA, 'app.db'), { readonly: true })
  const rows = db
    .prepare(
      `select r.id, r.cast_member_id as memberId, m.name as member, a.rel_path as rel
         from cast_member_refs r
         join cast_members m on m.id = r.cast_member_id
         join assets a on a.id = r.asset_id
        order by r.cast_member_id, r.id`,
    )
    .all()
  db.close()

  const live = rows.map((r) => ({ ...r, file: path.join(USER_DATA, 'storage', r.rel) })).filter((r) => fs.existsSync(r.file))
  for (const r of live) r.hash = crypto.createHash('md5').update(fs.readFileSync(r.file)).digest('hex')

  // Byte-identical images enrolled twice. Within a member they are wasted refs that
  // skew any min/max-over-refs aggregation; ACROSS members they are a labelling
  // error — the same face claimed by two identities — and no encoder can be scored
  // fairly against them.
  const byHash = new Map()
  for (const r of live) byHash.set(r.hash, [...(byHash.get(r.hash) ?? []), r])
  const crossMember = [...byHash.values()].filter((g) => new Set(g.map((r) => r.member)).size > 1)
  const dupWithin = [...byHash.values()].filter((g) => g.length > 1 && new Set(g.map((r) => r.member)).size === 1)

  const seen = new Set()
  const deduped = live.filter((r) => !seen.has(r.hash) && seen.add(r.hash))
  return { refs: deduped, crossMember, dupWithin, rawCount: live.length }
}

// ---------- encoders ---------------------------------------------------------

function packCHW({ data, width, height }) {
  const plane = width * height
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) out[c * plane + i] = (data[i * 3 + c] / 255 - MEAN[c]) / STD[c]
  return out
}

async function preprocess(file, size, fit) {
  const { data, info } = await sharp(file)
    .removeAlpha()
    .resize(size, size, { fit, position: 'centre', kernel: 'cubic' })
    .raw()
    .toBuffer({ resolveWithObject: true })
  return packCHW({ data, width: info.width, height: info.height })
}

async function encode(label, modelFile, files, size, fit, batch = 8) {
  const session = await ort.InferenceSession.create(modelFile)
  const out = []
  for (let i = 0; i < files.length; i += batch) {
    const chunk = files.slice(i, i + batch)
    const planes = await Promise.all(chunk.map((f) => preprocess(f, size, fit)))
    const flat = new Float32Array(planes.length * planes[0].length)
    planes.forEach((p, j) => flat.set(p, j * p.length))
    const res = await session.run({
      [session.inputNames[0]]: new ort.Tensor('float32', flat, [planes.length, 3, size, size]),
    })
    const v = res[session.outputNames[0]].data
    const dim = v.length / planes.length
    for (let j = 0; j < planes.length; j++) out.push(Float32Array.from(v.slice(j * dim, (j + 1) * dim)))
    process.stderr.write(`\r  ${label} ${out.length}/${files.length}   `)
  }
  process.stderr.write('\n')
  return out
}

/** CCIP's own 1.6KB metric head: (N,768) in, an N x N difference matrix out. */
let metricSession
async function ccipDifferences(vectors) {
  metricSession ??= await ort.InferenceSession.create(path.join(MODELS, CCIP_DIR, 'model_metrics.onnx'))
  const dim = vectors[0].length
  const flat = new Float32Array(vectors.length * dim)
  vectors.forEach((v, i) => flat.set(v, i * dim))
  const res = await metricSession.run({
    [metricSession.inputNames[0]]: new ort.Tensor('float32', flat, [vectors.length, dim]),
  })
  const d = res[metricSession.outputNames[0]].data
  return vectors.map((_, i) => Array.from(d.slice(i * vectors.length, (i + 1) * vectors.length)))
}

// ---------- vector math (mirrors faceVector.ts) ------------------------------

const l2 = (v) => {
  let n = 0
  for (const x of v) n += x * x
  n = Math.sqrt(n) || 1
  return v.map((x) => x / n)
}
const meanVector = (vs) => {
  const m = new Float32Array(vs[0].length)
  for (const v of vs) for (let i = 0; i < v.length; i++) m[i] += v[i] / vs.length
  return m
}
const centre = (v, m) => l2(v.map((x, i) => x - m[i]))
const centroidOf = (vs, m) => l2(meanVector(vs.map((v) => centre(v, m))))
const cos = (a, b) => {
  let d = 0,
    na = 0,
    nb = 0
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const q = Math.sqrt(na) * Math.sqrt(nb)
  return q > 0 ? d / q : 0
}

// ---------- leave-one-out harness -------------------------------------------

/** `decide(i, allowed)` -> accepted member name, or null to abstain. May be async. */
async function evaluate(refs, decide) {
  const members = [...new Set(refs.map((r) => r.memberId))]
  const idxOf = (mid) => refs.flatMap((r, i) => (r.memberId === mid ? [i] : []))
  const all = refs.map((_, i) => i)

  let knownNamed = 0,
    knownRight = 0,
    knownTotal = 0
  let unknownAbstained = 0,
    unknownTotal = 0

  for (const mid of members) {
    const own = idxOf(mid)
    if (own.length < 2) continue
    for (const i of own) {
      const name = await decide(
        i,
        all.filter((j) => j !== i),
      )
      knownTotal++
      if (name !== null) {
        knownNamed++
        if (name === refs[i].member) knownRight++
      }
    }
  }
  for (const mid of members) {
    const allowed = all.filter((j) => refs[j].memberId !== mid)
    if (new Set(allowed.map((j) => refs[j].memberId)).size < 2) continue
    for (const i of idxOf(mid)) {
      unknownTotal++
      if ((await decide(i, allowed)) === null) unknownAbstained++
    }
  }

  const precision = knownNamed ? knownRight / knownNamed : 0
  const recall = knownTotal ? knownRight / knownTotal : 0
  const reject = unknownTotal ? unknownAbstained / unknownTotal : 0
  return {
    precision,
    recall,
    reject,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    abstain: knownTotal ? 1 - knownNamed / knownTotal : 0,
    balanced: (recall + reject) / 2,
    knownRight,
    knownTotal,
    unknownAbstained,
    unknownTotal,
  }
}

const groupByMember = (refs, allowed) => {
  const m = new Map()
  for (const j of allowed) m.set(refs[j].member, [...(m.get(refs[j].member) ?? []), j])
  return m
}

/** Rule A: centre -> per-member centroid -> cosine -> runner-up gap. */
const ruleA =
  (refs, vectors, minGap = MIN_GAP) =>
  (i, allowed) => {
    const mean = meanVector(allowed.map((j) => vectors[j]))
    const gallery = [...groupByMember(refs, allowed)].map(([name, js]) => ({
      name,
      centroid: centroidOf(
        js.map((j) => vectors[j]),
        mean,
      ),
    }))
    if (gallery.length < 2) return null
    const q = centre(vectors[i], mean)
    const ranked = gallery.map((g) => ({ name: g.name, score: cos(q, g.centroid) })).sort((a, b) => b.score - a.score)
    return ranked[0].score - ranked[1].score >= minGap ? ranked[0].name : null
  }

/** Rules B/C: CCIP's metric against each stored ref, aggregated per member. */
const ruleRefDist = (refs, diffs, threshold, agg) => (i, allowed) => {
  const ranked = [...groupByMember(refs, allowed)]
    .map(([name, js]) => ({ name, d: agg(js.map((j) => diffs[i][j])) }))
    .sort((a, b) => a.d - b.d)
  return ranked[0].d < threshold ? ranked[0].name : null
}

/** Rules D/E: CCIP's metric against a per-member MEAN feature. */
const ruleCentroidDist = (refs, vectors, threshold, minGap) => async (i, allowed) => {
  const groups = [...groupByMember(refs, allowed)]
  const rows = [vectors[i], ...groups.map(([, js]) => meanVector(js.map((j) => vectors[j])))]
  const d = (await ccipDifferences(rows))[0]
  const ranked = groups.map(([name], k) => ({ name, d: d[k + 1] })).sort((a, b) => a.d - b.d)
  if (ranked[0].d >= threshold) return null
  if (minGap != null && ranked.length > 1 && ranked[1].d - ranked[0].d < minGap) return null
  return ranked[0].name
}

const min = (ds) => Math.min(...ds)
const median = (ds) => {
  const s = [...ds].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

// ---------- report -----------------------------------------------------------

const pct = (x) => (x * 100).toFixed(1).padStart(5) + '%'
const report = (label, r) =>
  console.log(
    `  ${label.padEnd(12)} precision ${pct(r.precision)}  recall ${pct(r.recall)}  F1 ${pct(r.f1)}  ` +
      `abstain ${pct(r.abstain)}  reject-stranger ${pct(r.reject)}  balanced ${pct(r.balanced)}  ` +
      `[${r.knownRight}/${r.knownTotal} named right, ${r.unknownAbstained}/${r.unknownTotal} strangers rejected]`,
  )

// ---------- run --------------------------------------------------------------

const { refs, crossMember, dupWithin, rawCount } = loadRefs()

if (crossMember.length) {
  console.log('\n!! The SAME image is enrolled under more than one name — a labelling error,')
  console.log('   not an encoder problem. These identities are either duplicates that need')
  console.log('   merging, or a mistag. Excluded below; fix them and re-run.')
  for (const g of crossMember) console.log(`   ${g.map((r) => `${r.member}#${r.id}`).join('  ==  ')}`)
}
if (dupWithin.length)
  console.log(`\n   ${dupWithin.length} byte-identical duplicate(s) within a member — deduped (they skew min-over-refs).`)

const counts = new Map()
for (const r of refs) counts.set(r.member, (counts.get(r.member) ?? 0) + 1)
console.log(`\n${refs.length} distinct references (of ${rawCount}) over ${counts.size} cast members`)
console.log(`  refs/member: ${[...counts.values()].sort((a, b) => b - a).join(' ')}\n`)

const files = refs.map((r) => r.file)
const clip = (await encode('clip', path.join(MODELS, 'vision_model.onnx'), files, 224, 'cover')).map(l2)
const ccip = await encode(CCIP_DIR, path.join(MODELS, CCIP_DIR, 'model_feat.onnx'), files, 384, 'fill')
const diffs = await ccipDifferences(ccip)
const { threshold } = JSON.parse(fs.readFileSync(path.join(MODELS, CCIP_DIR, 'metrics.json'), 'utf8'))

const same = [],
  diff = []
for (let i = 0; i < refs.length; i++)
  for (let j = i + 1; j < refs.length; j++) (refs[i].member === refs[j].member ? same : diff).push(diffs[i][j])
const stat = (a) => {
  const s = [...a].sort((x, y) => x - y)
  return `n=${a.length} min=${s[0].toFixed(3)} p25=${s[(a.length * 0.25) | 0].toFixed(3)} median=${s[(a.length / 2) | 0].toFixed(3)} p75=${s[(a.length * 0.75) | 0].toFixed(3)} max=${s.at(-1).toFixed(3)}`
}
console.log(
  `\nCCIP pairwise distances   (published threshold ${threshold.toFixed(4)}, dims clip ${clip[0].length} / ccip ${ccip[0].length})`,
)
console.log(`  same character: ${stat(same)}`)
console.log(`  diff character: ${stat(diff)}\n`)

report('A/clip', await evaluate(refs, ruleA(refs, clip)))
report('A/ccip', await evaluate(refs, ruleA(refs, ccip)))
report('B/ccip min', await evaluate(refs, ruleRefDist(refs, diffs, threshold, min)))
report('C/ccip med', await evaluate(refs, ruleRefDist(refs, diffs, threshold, median)))
report('D/ccip mean', await evaluate(refs, ruleCentroidDist(refs, ccip, threshold, null)))

// The published threshold is tuned on full character images, not tight face crops.
console.log('\n  rule A gap sweep — 0.15 was measured for CLIP; a different encoder needs its own:')
for (const g of [0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4]) {
  report(`  clip gap=${g.toFixed(2)}`, await evaluate(refs, ruleA(refs, clip, g)))
  report(`  ccip gap=${g.toFixed(2)}`, await evaluate(refs, ruleA(refs, ccip, g)))
}

console.log('\n  rule D threshold sweep:')
for (const t of [0.1, 0.13, 0.16, threshold, 0.2, 0.24, 0.28])
  report(`  t=${t.toFixed(3)}`, await evaluate(refs, ruleCentroidDist(refs, ccip, t, null)))

// Is the encoder the bottleneck, or the size of the gallery it is matching against?
// Score the CURRENT production rule broken down by how many references the held-out
// face's member has left to be recognised by.
console.log('\n  recall by references-per-member (rule A/clip, gap 0.15 — the shipping rule):')
{
  const counts = new Map()
  for (const r of refs) counts.set(r.memberId, (counts.get(r.memberId) ?? 0) + 1)
  const decide = ruleA(refs, clip, MIN_GAP)
  const decideC = ruleA(refs, ccip, MIN_GAP)
  const buckets = new Map()
  const all = refs.map((_, i) => i)
  for (let i = 0; i < refs.length; i++) {
    const n = counts.get(refs[i].memberId)
    if (n < 2) continue
    const allowed = all.filter((j) => j !== i)
    const b = n >= 5 ? '5+' : String(n)
    const e = buckets.get(b) ?? { total: 0, clip: 0, ccip: 0 }
    e.total++
    if (decide(i, allowed) === refs[i].member) e.clip++
    if (decideC(i, allowed) === refs[i].member) e.ccip++
    buckets.set(b, e)
  }
  for (const b of ['2', '3', '4', '5+']) {
    const e = buckets.get(b)
    if (!e) continue
    console.log(
      `    ${b.padEnd(3)} refs (${String(e.total).padStart(2)} faces):  clip ${pct(e.clip / e.total)}   ccip ${pct(e.ccip / e.total)}`,
    )
  }
}

console.log('\n  rule E — threshold 0.20 plus a runner-up gap:')
for (const g of [0.02, 0.04, 0.06, 0.1]) report(`  gap=${g.toFixed(2)}`, await evaluate(refs, ruleCentroidDist(refs, ccip, 0.2, g)))
console.log()

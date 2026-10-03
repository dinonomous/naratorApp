/**
 * Builds the face bench's CANDIDATES and the page you verify them on.
 *
 *   pnpm bench:build            -> tools/eval-out/face-bench/{crops/, candidates.json, review.html}
 *
 * Then open review.html, fix every wrong label, name the unlabelled faces,
 * export, and run `pnpm bench:freeze <export.json>`.
 *
 * Three things this must get right, or the comparison means nothing:
 *
 *  1. PIXELS. Every crop is cut exactly as castId cut it — the chapter's raw
 *     image, the panel's bbox, the stored (already margin-expanded) face box —
 *     so another encoder sees what CLIP saw. `pnpm bench:check-crops` proves it
 *     by re-embedding crops with the shipped CLIP model and comparing them to
 *     the vectors in the DB.
 *  2. SELECTION WITHOUT AN ENCODER. Panels are picked by coverage quotas on
 *     labels and on pixel-level tags (size, truncation, darkness, greyscale,
 *     crowding, chapter era) — never by CLIP's scores or its diversity. A set
 *     chosen by how CLIP sees faces would quietly be a set CLIP is good at.
 *  3. THE HARD FACES. Faces castId could NOT name are deliberately included
 *     and labelled by hand. Without them the bench only holds faces CLIP (or
 *     the LLM) already named, which is the same bias by another route.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import sharp from 'sharp'
import { defaultDbPath } from '../dbPath'
import { CROPS_DIR, OUT_DIR, VECTORS_DIR, cropFile, writeVectors, type FaceTags, type UniverseFace, type UniverseRef } from './common'

const SERIES = ['the-mafia-nanny-legacy', 'morgana-and-oz']
const STORAGE = path.join(path.dirname(defaultDbPath()), 'storage')

/** Per-member caps, so davina's 500 faces do not become most of the bench. */
const MEMBER_CAP = 40
const MEMBER_CAP_MAJOR: Record<string, number> = { davina: 60, 'mr. angelini': 50, mikey: 45 }
/**
 * Edge-case traits, cut at THIS data's percentiles rather than at round
 * numbers: almost no face here is under 64px (the detector's minimum plus the
 * crop margin) and nothing is truly greyscale, so absolute cuts selected
 * nothing. One definition, used by both selection and the report.
 */
const TRAITS: Record<string, (f: UniverseFace) => boolean> = {
  solo: (f) => f.tags.facesInPanel === 1, // the common case, and the easiest to under-sample
  crowded: (f) => f.tags.facesInPanel >= 2,
  crowd3: (f) => f.tags.facesInPanel >= 3,
  small: (f) => f.tags.minSide < 96, // ~3% of faces
  truncated: (f) => f.tags.truncated,
  dark: (f) => f.tags.luma < 70, // ~10th percentile
  muted: (f) => f.tags.sat < 0.2, // ~5th percentile: flashback / desaturated panels
  early: (f) => f.chapter <= 22, // the art drifts across 40 chapters
  late: (f) => f.chapter >= 35,
}
/** Coverage quotas. A panel is taken when it moves any unmet quota. */
const QUOTAS: Record<string, number> = {
  unlabelled: 150, // castId could not name these: the hard ones
  solo: 170,
  crowded: 150,
  crowd3: 60,
  small: 50,
  truncated: 60,
  dark: 50,
  muted: 45,
  early: 80,
  late: 80,
}
/** Every chapter contributes: art drift, and a dev/test split by chapter needs both halves populated. */
const PER_CHAPTER_MIN = 12
const FACE_CAP = 650

// ── snapshot ──────────────────────────────────────────────────────────────────
interface Row {
  id: number
  embedding: Buffer
  name: string | null
  x1: number
  y1: number
  x2: number
  y2: number
  panelIndex: number
  panelId: number
  bx1: number
  by1: number
  bx2: number
  by2: number
  chapter: number
  raw: string
  gstatus: string | null
  gby: string | null
}

const db = new Database(process.argv[2] ?? defaultDbPath(), { readonly: true })
fs.mkdirSync(CROPS_DIR, { recursive: true })
fs.mkdirSync(path.join(OUT_DIR, 'context'), { recursive: true })

const faces: UniverseFace[] = []
const refs: UniverseRef[] = []
const members: Record<string, string[]> = {}
const prefill = new Map<string, { label: string; source: string }>()
/** The production CLIP vectors, straight from the DB — the baseline encoder needs no re-embedding. */
const dbVectors = new Map<string, Float32Array>()
const asVector = (b: Buffer) => {
  const copy = Buffer.from(b)
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4)
}

/** mulberry32 — a seeded shuffle, so the bench is reproducible from the same DB. */
function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function stats(data: Buffer, channels: number): { luma: number; sat: number } {
  let l = 0
  let s = 0
  const n = data.length / channels
  for (let i = 0; i < data.length; i += channels) {
    const r = data[i] / 255
    const g = data[i + 1] / 255
    const b = data[i + 2] / 255
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    l += 0.299 * r + 0.587 * g + 0.114 * b
    s += max === 0 ? 0 : (max - min) / max
  }
  return { luma: (l / n) * 255, sat: s / n }
}

async function main() {
  for (const series of SERIES) {
    const memberRows = db.prepare(`SELECT id, name, aliases FROM cast_members WHERE series_slug = ?`).all(series) as {
      id: number
      name: string
      aliases: string
    }[]
    const canonical = new Map<string, string>()
    for (const m of memberRows) {
      for (const n of [m.name, ...(JSON.parse(m.aliases || '[]') as string[])]) canonical.set(n.trim().toLowerCase(), m.name)
    }
    members[series] = memberRows.map((m) => m.name).sort()

    // References: the stored 512px crops, which is what production embeds.
    const refRows = db
      .prepare(
        `SELECT r.id, c.name, a.rel_path AS rel, r.embedding, r.chapter_number AS chapter FROM cast_member_refs r
           JOIN cast_members c ON c.id = r.cast_member_id JOIN assets a ON a.id = r.asset_id
          WHERE c.series_slug = ? AND r.embedding IS NOT NULL`,
      )
      .all(series) as { id: number; name: string; rel: string; embedding: Buffer; chapter: number }[]
    for (const r of refRows) {
      const key = `${series}/ref/${r.id}`
      dbVectors.set(key, asVector(r.embedding))
      const crop = cropFile(key).replace(/\.png$/, path.extname(r.rel))
      fs.copyFileSync(path.join(STORAGE, r.rel), path.join(CROPS_DIR, crop))
      refs.push({ key, series, member: r.name, chapter: r.chapter, crop })
    }

    const rows = db
      .prepare(
        `SELECT f.id, f.name, f.embedding, f.x1, f.y1, f.x2, f.y2, p.panel_index AS panelIndex, p.id AS panelId,
                p.bbox_x1 AS bx1, p.bbox_y1 AS by1, p.bbox_x2 AS bx2, p.bbox_y2 AS by2,
                c.chapter_number AS chapter, a.rel_path AS raw, g.status AS gstatus, g.resolved_by AS gby
           FROM panel_faces f JOIN panels p ON p.id = f.panel_id JOIN chapters c ON c.id = p.chapter_id
           JOIN assets a ON a.id = c.raw_image_asset_id LEFT JOIN face_groups g ON g.id = f.group_id
          WHERE c.series_slug = ? AND f.embedding IS NOT NULL
          ORDER BY c.chapter_number, p.panel_index`,
      )
      .all(series) as Row[]
    const perPanel = new Map<number, number>()
    for (const r of db
      .prepare(
        `SELECT f.panel_id AS pid, count(*) AS n FROM panel_faces f JOIN panels p ON p.id = f.panel_id
           JOIN chapters c ON c.id = p.chapter_id WHERE c.series_slug = ? GROUP BY f.panel_id`,
      )
      .all(series) as { pid: number; n: number }[])
      perPanel.set(r.pid, r.n)

    // One decode per chapter: a webtoon strip is tens of thousands of pixels
    // tall, and re-decoding it per face would dominate the run.
    const byRaw = new Map<string, Row[]>()
    for (const r of rows) (byRaw.get(r.raw) ?? byRaw.set(r.raw, []).get(r.raw)!).push(r)
    for (const [raw, chapterRows] of byRaw) {
      const { data, info } = await sharp(path.join(STORAGE, raw), { limitInputPixels: false })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const source = () => sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })

      for (const r of chapterRows) {
        const key = `${series}/${r.chapter}/${r.panelIndex}/${r.x1},${r.y1},${r.x2},${r.y2}`
        dbVectors.set(key, asVector(r.embedding))
        const left = r.bx1 + r.x1
        const top = r.by1 + r.y1
        const width = r.x2 - r.x1
        const height = r.y2 - r.y1
        const crop = cropFile(key)
        const face = await source().extract({ left, top, width, height }).raw().toBuffer({ resolveWithObject: true })
        await sharp(face.data, { raw: face.info }).png().toFile(path.join(CROPS_DIR, crop))

        // Context for the reviewer: the face plus its hair, clothes and
        // neighbours, which is how a person tells two lookalikes apart.
        const pw = r.bx2 - r.bx1
        const ph = r.by2 - r.by1
        const cx1 = Math.max(0, r.x1 - width)
        const cy1 = Math.max(0, r.y1 - height * 0.6)
        const cx2 = Math.min(pw, r.x2 + width)
        const cy2 = Math.min(ph, r.y2 + height * 1.4)
        await source()
          .extract({
            left: Math.round(r.bx1 + cx1),
            top: Math.round(r.by1 + cy1),
            width: Math.round(cx2 - cx1),
            height: Math.round(cy2 - cy1),
          })
          .resize(260, 260, { fit: 'inside' })
          .jpeg({ quality: 80 })
          .toFile(path.join(OUT_DIR, 'context', crop.replace(/\.png$/, '.jpg')))

        const tags: FaceTags = {
          minSide: Math.min(width, height),
          truncated: r.x1 <= 1 || r.y1 <= 1 || r.x2 >= pw - 1 || r.y2 >= ph - 1,
          facesInPanel: perPanel.get(r.panelId) ?? 1,
          ...stats(face.data, face.info.channels),
        }
        const dbName = r.name ? (canonical.get(r.name.trim().toLowerCase()) ?? null) : null
        const ignored = r.gstatus === 'ignored'
        faces.push({ key, series, chapter: r.chapter, panel: r.panelIndex, box: [r.x1, r.y1, r.x2, r.y2], dbName, ignored, crop, tags })
        if (dbName) prefill.set(key, { label: dbName, source: 'named in the app' })
        else if (ignored)
          prefill.set(key, { label: '__extra__', source: r.gby === 'human' ? 'you ignored its group' : 'the LLM ignored its group' })
      }
      console.log(`[bench] ${series} ch${chapterRows[0].chapter}: ${chapterRows.length} faces`)
    }
  }

  // Morgana is the user's own Phase-1 hand labelling — authoritative, so it
  // pre-fills over whatever the DB says.
  const morgana = JSON.parse(fs.readFileSync(path.join('tools', 'evals', 'morgana-and-oz-ch1-faces.json'), 'utf8')) as {
    labels: { panelIndex: number; box: number[]; label: string | null }[]
  }
  for (const l of morgana.labels) {
    const key = `morgana-and-oz/1/${l.panelIndex}/${l.box.join(',')}`
    if (faces.some((f) => f.key === key)) prefill.set(key, { label: l.label ?? '__extra__', source: 'your hand label' })
  }

  writeVectors(path.join(VECTORS_DIR, 'clip.json'), 'clip-vit-b32 (production, from the DB)', dbVectors)

  const chosen = select()
  const candidates = faces.filter((f) => chosen.has(f.key))
  fs.writeFileSync(
    path.join(OUT_DIR, 'candidates.json'),
    JSON.stringify({ faces, refs, members, candidates: candidates.map((f) => f.key), prefill: Object.fromEntries(prefill) }),
  )
  fs.writeFileSync(path.join(OUT_DIR, 'review.html'), reviewPage(candidates))
  report(candidates)
}

// ── selection ─────────────────────────────────────────────────────────────────
/**
 * Every Morgana face (one chapter, hand-labelled: the other art style and the
 * cold-start case), plus Mafia PANELS chosen greedily: each step takes the panel
 * that moves the most unmet quotas, ties broken by a seeded shuffle. Whole
 * panels, so multi-face panels arrive with all their faces.
 */
function select(): Set<string> {
  const chosen = new Set(faces.filter((f) => f.series === 'morgana-and-oz').map((f) => f.key))
  const mafia = faces.filter((f) => f.series === 'the-mafia-nanny-legacy')
  const panels = new Map<string, UniverseFace[]>()
  for (const f of mafia) {
    const k = `${f.chapter}/${f.panel}`
    ;(panels.get(k) ?? panels.set(k, []).get(k)!).push(f)
  }
  const random = rng(20261001)
  const order = [...panels.keys()]
    .map((k) => ({ k, r: random() }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.k)

  const need: Record<string, number> = { ...QUOTAS }
  const memberNeed = new Map<string, number>()
  const label = (f: UniverseFace) => prefill.get(f.key)?.label
  for (const f of mafia) {
    const l = label(f)
    if (l && l !== '__extra__' && !memberNeed.has(l)) memberNeed.set(l, MEMBER_CAP_MAJOR[l] ?? MEMBER_CAP)
  }
  const traits = (f: UniverseFace): string[] => {
    const t = Object.keys(TRAITS).filter((k) => TRAITS[k](f))
    if (!label(f)) t.push('unlabelled')
    t.push(`chapter:${f.chapter}`)
    return t
  }
  for (const f of mafia) need[`chapter:${f.chapter}`] = PER_CHAPTER_MIN
  const gain = (fs: UniverseFace[]) => {
    let g = 0
    for (const f of fs) {
      const l = label(f)
      if (l === '__extra__')
        g += 2 // every extra the set can get: rejection is half the test
      else if (l && (memberNeed.get(l) ?? 0) > 0) g += 1
      for (const t of traits(f)) if (need[t] > 0) g += 1
    }
    return g
  }

  let total = chosen.size
  const remaining = new Set(order)
  while (total < FACE_CAP && remaining.size > 0) {
    let best: string | null = null
    let bestGain = 0
    for (const k of order) {
      if (!remaining.has(k)) continue
      const g = gain(panels.get(k)!)
      if (g > bestGain) {
        best = k
        bestGain = g
      }
    }
    if (!best) break
    remaining.delete(best)
    for (const f of panels.get(best)!) {
      chosen.add(f.key)
      total++
      const l = label(f)
      if (l && memberNeed.has(l)) memberNeed.set(l, memberNeed.get(l)! - 1)
      for (const t of traits(f)) need[t]--
    }
  }
  return chosen
}

function report(candidates: UniverseFace[]) {
  const by = (fn: (f: UniverseFace) => string) => {
    const m = new Map<string, number>()
    for (const f of candidates) m.set(fn(f), (m.get(fn(f)) ?? 0) + 1)
    return [...m]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k}:${n}`)
      .join('  ')
  }
  console.log(`\n[bench] snapshot: ${faces.length} faces, ${refs.length} references`)
  console.log(
    `[bench] candidates: ${candidates.length} faces in ${new Set(candidates.map((f) => `${f.series}/${f.chapter}/${f.panel}`)).size} panels`,
  )
  console.log(`  by label:   ${by((f) => prefill.get(f.key)?.label ?? '(unlabelled)')}`)
  console.log(`  by chapter: ${by((f) => `${f.series === 'morgana-and-oz' ? 'M' : ''}${f.chapter}`)}`)
  console.log(
    `  edge cases: ${Object.entries(TRAITS)
      .map(([k, fn]) => `${k}:${candidates.filter(fn).length}`)
      .join('  ')}`,
  )
  console.log(`\n  review: ${path.resolve(OUT_DIR, 'review.html')}`)
}

// ── review page ──────────────────────────────────────────────────────────────
function reviewPage(candidates: UniverseFace[]): string {
  const data = candidates.map((f) => ({
    key: f.key,
    series: f.series,
    where: `ch${f.chapter} · panel ${f.panel}`,
    ctx: `context/${f.crop.replace(/\.png$/, '.jpg')}`,
    crop: `crops/${f.crop}`,
    label: prefill.get(f.key)?.label ?? '',
    source: prefill.get(f.key)?.source ?? 'castId could not name it',
  }))
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Face bench review</title>
<style>
:root{--bg:#f6f3ee;--card:#fff;--ink:#1d1b18;--mute:#6b665e;--line:#e3ddd2;--seal:#c8442f;--ok:#2e7d4f}
@media (prefers-color-scheme:dark){:root{--bg:#161513;--card:#201f1c;--ink:#ece8e1;--mute:#9a948a;--line:#34312c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.45 system-ui,sans-serif}
header{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}
h1{font-size:15px;margin:0}button{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:999px;padding:6px 14px;cursor:pointer}
button.primary{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.help{color:var(--mute);max-width:820px;padding:10px 16px 0}
nav{padding:8px 16px;display:flex;flex-wrap:wrap;gap:6px}nav a{color:var(--ink);text-decoration:none;border:1px solid var(--line);border-radius:999px;padding:2px 10px;font-size:12px}
section{padding:6px 16px 18px}h2{font-size:14px;margin:14px 0 8px}h2 small{color:var(--mute);font-weight:400}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:10px}
.tile{background:var(--card);border:2px solid var(--line);border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:5px}
.tile.changed{border-color:var(--seal)}.tile.done{border-color:var(--ok)}
.imgs{position:relative}.imgs img.ctx{width:100%;height:150px;object-fit:contain;background:#0001;border-radius:6px}
.imgs img.face{position:absolute;right:4px;bottom:4px;width:52px;height:52px;object-fit:cover;border:2px solid #fff;border-radius:6px;box-shadow:0 1px 4px #0006}
.meta{color:var(--mute);font-size:11px}select{font:inherit;width:100%;padding:4px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--ink)}
label.chk{font-size:11px;color:var(--mute);margin-right:8px;white-space:nowrap}
</style></head><body>
<header><h1>Face bench review</h1><span id="progress"></span>
<button class="primary" id="export">Export review</button><button id="reset" title="Forget every change on this page">Reset</button></header>
<p class="help">Each tile is one detected face: the large image shows its surroundings, the small inset is the exact crop the models see.
<b>Fix any wrong name</b>, and <b>name every face in "castId could not name"</b>. Use <i>new character</i> for a real character who is not in the cast list,
<i>extra</i> for background people, <i>not a face</i> for detector mistakes, and <i>skip</i> when you genuinely can't tell (skipped faces are left out).
Tick <i>hard angle</i> for profiles, backs of heads, looking down; <i>occluded</i> when a hand, hair, bubble or another face covers it.
Your progress is saved in this browser. When done, press Export and give the file to Claude.</p>
<nav id="nav"></nav><main id="main"></main>
<script>
const DATA=${JSON.stringify(data)};
const MEMBERS=${JSON.stringify(members)};
const SPECIAL=[['__new__','— new character (not in cast)'],['__extra__','— extra / background'],['__nonface__','— not a face'],['__skip__','— skip (can\\'t tell)']];
const STORE='face-bench-review-v1';
let state={};try{state=JSON.parse(localStorage.getItem(STORE)||'{}')}catch{}
const save=()=>{try{localStorage.setItem(STORE,JSON.stringify(state))}catch{}};
const cur=d=>state[d.key]?.label??d.label;
function render(){
  const groups=new Map();
  for(const d of DATA){const g=d.series+' · '+(d.label===''?'castId could not name':d.label==='__extra__'?'marked as extras':d.label);(groups.get(g)||groups.set(g,[]).get(g)).push(d)}
  const order=[...groups].sort((a,b)=>(a[0].includes('could not')?-1:0)-(b[0].includes('could not')?-1:0)||b[1].length-a[1].length);
  const nav=document.getElementById('nav'),main=document.getElementById('main');nav.innerHTML='';main.innerHTML='';
  order.forEach(([g,items],i)=>{
    const a=document.createElement('a');a.href='#g'+i;a.textContent=g+' ('+items.length+')';nav.append(a);
    const sec=document.createElement('section');sec.id='g'+i;sec.innerHTML='<h2>'+g+' <small>'+items.length+' faces</small></h2>';
    const grid=document.createElement('div');grid.className='grid';
    for(const d of items){
      const t=document.createElement('div');t.className='tile';
      const opts=[['','— choose —'],...MEMBERS[d.series].map(m=>[m,m]),...SPECIAL];
      t.innerHTML='<div class="imgs"><img class="ctx" loading="lazy" src="'+d.ctx+'"><img class="face" loading="lazy" src="'+d.crop+'"></div>'+
        '<div class="meta">'+d.where+' · '+d.source+'</div><select>'+opts.map(([v,l])=>'<option value="'+v+'">'+l+'</option>').join('')+'</select>'+
        '<div><label class="chk"><input type="checkbox" data-k="hardAngle"> hard angle</label><label class="chk"><input type="checkbox" data-k="occluded"> occluded</label></div>';
      const sel=t.querySelector('select');sel.value=cur(d);
      const paint=()=>{const v=cur(d);t.classList.toggle('changed',v!==d.label&&v!=='');t.classList.toggle('done',v!=='')};
      sel.onchange=()=>{state[d.key]={...state[d.key],label:sel.value};save();paint();progress()};
      t.querySelectorAll('input').forEach(c=>{c.checked=!!state[d.key]?.[c.dataset.k];c.onchange=()=>{state[d.key]={...state[d.key],[c.dataset.k]:c.checked};save()}});
      paint();grid.append(t)}
    sec.append(grid);main.append(sec)})}
function progress(){const open=DATA.filter(d=>cur(d)==='').length,changed=DATA.filter(d=>state[d.key]?.label!==undefined&&state[d.key].label!==d.label).length;
  document.getElementById('progress').textContent=open+' still unnamed · '+changed+' changed · '+DATA.length+' faces'}
document.getElementById('export').onclick=()=>{
  const out={version:1,exported:new Date().toISOString(),decisions:Object.fromEntries(DATA.map(d=>[d.key,{label:cur(d),hardAngle:!!state[d.key]?.hardAngle,occluded:!!state[d.key]?.occluded}]))};
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(out,null,1)],{type:'application/json'}));a.download='face-bench-review.json';a.click()};
document.getElementById('reset').onclick=()=>{if(confirm('Forget every change on this page?')){state={};save();render();progress()}};
render();progress();
</script></body></html>`
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

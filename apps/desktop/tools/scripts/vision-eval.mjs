#!/usr/bin/env node
// Which vision model should PANEL_VISION_SYSTEM actually run on?
//
// Throwaway, read-only against the app DB. Sends the REAL production prompt
// (imported from the compiled main/, not a copy) over real panel crops from a
// chapter that is already narrated, so whatever this measures transfers
// directly to the vision stage.
//
// What it measures, in priority order — the same order the prompt itself sets:
//   1. SPEAKER ATTRIBUTION — who said each line. The thing that is actually
//      broken today, and the only score with hand-built ground truth.
//   2. Line recall — did the model report the dialogue at all.
//   3. Cost per chapter, computed from OpenRouter's own /models pricing and
//      the token counts the API reports back. Not estimated.
//   4. Latency and hard failures (schema misses, empty responses).
//
// Ground truth lives in tools/scripts/vision-eval.truth.json, keyed by panel index,
// and was written by eye from the panel crops (`--dump-panels` writes them out
// so they can be looked at). No ground truth for a panel == that panel scores
// recall and cost only.
//
// Usage:
//   pnpm exec tsc -p tools/checks/tsconfig.json && pnpm exec tsc -p tools/evals/tsconfig.json
//   node tools/scripts/vision-eval.mjs --db /path/to/COPY-of-app.db --dump-panels
//   node tools/scripts/vision-eval.mjs --db /path/to/COPY-of-app.db
//   node tools/scripts/vision-eval.mjs --models a,b      # run a subset
//   node tools/scripts/vision-eval.mjs --series <slug> --chapter 28
//
// Needs OPENROUTER_API_KEY in .env — unless every requested model is local
// (see below), in which case no key is needed at all.
//
// A model id starting with `local/` is routed to a local OpenAI-compatible
// server (LM Studio, Ollama, ...) instead of OpenRouter: no auth, no pricing,
// same request/scoring path otherwise. Point LMSTUDIO_URL at it if it isn't
// LM Studio's default, and pass the model name exactly as the server expects
// it (LM Studio: the identifier shown in its "Local Server" tab), e.g.:
//   node tools/scripts/vision-eval.mjs --models local/qwen3-vl-8b

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import Database from 'better-sqlite3'
import sharp from 'sharp'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '../..')
const COMPILED = path.join(ROOT, 'node_modules/.cache/checks/main')

// The production prompt and encoder, not a copy of them. If this import fails,
// run `pnpm exec tsc -p tools/checks/tsconfig.json` first.
const { PANEL_VISION_SYSTEM, buildBatchParts, PanelVisionBatchSchema } = await import(path.join(COMPILED, 'features/vision/panelVision.js'))
const { panelFacesToTags } = await import(path.join(COMPILED, 'shared/media/panelAnnotate.js'))
const { extractJson } = await import(path.join(COMPILED, 'shared/llm/jsonExtract.js'))
const { z } = await import('zod')
const { openStoredChapter } = await import(path.join(ROOT, 'node_modules/.cache/evals/tools/evals/chapterSources.js'))
const { rawInput } = await import(path.join(COMPILED, 'shared/media/rawImage.js'))

/**
 * The zod contract as a JSON schema, so candidates are asked for the SAME
 * shape LLMService's withStructuredOutput pins in production. Sending plain
 * `json_object` instead is not a fair test: without the schema a model invents
 * its own field names (gemini returned scene_description/change_description)
 * and scores zero on a technicality rather than on reading the page.
 */
const JSON_SCHEMA = z.toJSONSchema(PanelVisionBatchSchema, { io: 'input' })

// ── config ─────────────────────────────────────────────────────────────────

const USERDATA = path.join(process.env.HOME, '.config/my-nextron-app (development)')
const dbFlag = process.argv.indexOf('--db')
if (dbFlag < 0 || !process.argv[dbFlag + 1]) throw new Error('Pass --db /path/to/COPY-of-app.db; never use the live database')
const DB_PATH = process.argv[dbFlag + 1]
const STORAGE = path.join(USERDATA, 'storage')
const OUT_DIR = path.join(ROOT, 'tools', 'eval-out')
const TRUTH_PATH = path.join(HERE, 'vision-eval.truth.json')

// Mirrors main/core/config.ts — the eval must send what production sends.
const PANEL_MAX_PX = 768
const BATCH_SIZE = 6
const MAX_ASPECT = 4
/** Per-request ceiling — see the abort in runModel for why this exists. */
const REQUEST_TIMEOUT_MS = Number(process.env.EVAL_TIMEOUT_MS ?? 180000)

/**
 * The candidates: the incumbent, plus every model that is BIGGER or NEWER and
 * still strictly cheaper than it on BOTH token axes.
 *
 * Round 1 was not a fair fight — a $1.50/$9.00 model against a field of small
 * cheap ones. 160 vision models on OpenRouter undercut gemini-3.5-flash on both
 * axes, so "cheaper" was never the constraint; picking small ones was a mistake
 * in the slate, not a property of the market.
 *
 * The most useful thing in here: gemini-3.6/3.7/3.8-flash are all NEWER than
 * 3.5-flash and cost half of it ($0.75/$3.75). If one of them holds the
 * incumbent's accuracy, the answer is a version bump, not a vendor change.
 *
 * Batch-endpoint variants are deliberately excluded even though several are
 * cheaper still: the vision stage runs inline in a pipeline the user is
 * watching, and batch latency is measured in minutes to hours.
 */
const CANDIDATES = [
  'google/gemini-3.5-flash', // the incumbent — control
  'google/gemini-3.8-flash', // newest Flash, half the price (promo — see notes)
  // Frontier-class from other vendors, all strictly cheaper than the incumbent.
  'anthropic/claude-haiku-4.5',
  'openai/gpt-5.4-mini',
  'openai/gpt-5-mini',
  'openai/gpt-5.6-luna-pro',
  'openai/o4-mini',
  'moonshotai/kimi-k2.6',
  'moonshotai/kimi-k2.5',
  'thinkingmachines/inkling',
  // Large open-weight and vision-specialist.
  'z-ai/glm-5v-turbo',
  'qwen/qwen3-vl-235b-a22b-thinking',
  'baidu/ernie-4.5-vl-424b-a47b',
  // Cheap and new — worth a look even though the round-1 small models failed.
  'meta/muse-spark-1.3-contributor',
  'xiaomi/mimo-v2.5',
  'google/gemini-3-flash-preview',
  'google/gemini-2.5-flash-lite',
]

// ── args ───────────────────────────────────────────────────────────────────

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const has = (name) => args.includes(`--${name}`)

const SERIES = flag('series', 'the-mafia-nanny-legacy')
const CHAPTER = Number(flag('chapter', 28))
const LIMIT = Number(flag('limit', 12))
const MODELS = flag('models', '')
  ? flag('models', '')
      .split(',')
      .map((s) => s.trim())
  : CANDIDATES

// ── env ────────────────────────────────────────────────────────────────────

function loadEnv() {
  const p = path.join(ROOT, '.env')
  if (!fs.existsSync(p)) return
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
loadEnv()
const KEY = process.env.OPENROUTER_API_KEY
const LMSTUDIO_URL = process.env.LMSTUDIO_URL ?? 'http://127.0.0.1:1234/v1/chat/completions'
const isLocal = (model) => model.startsWith('local/')

if (!KEY && MODELS.some((m) => !isLocal(m))) {
  console.error('OPENROUTER_API_KEY missing from .env')
  process.exit(1)
}

// ── panels ─────────────────────────────────────────────────────────────────

const db = new Database(DB_PATH, { readonly: true })

const chapter = db.prepare('select * from chapters where series_slug = ? and chapter_number = ?').get(SERIES, CHAPTER)
if (!chapter) throw new Error(`no chapter ${CHAPTER} for ${SERIES}`)
const chapterSource = await openStoredChapter(db, chapter.id, STORAGE)

const allPanels = db.prepare('select * from panels where chapter_id = ? order by panel_index').all(chapter.id)

/** camelCase view of a panel row — the compiled main/ helpers expect that shape. */
const asPanel = (r) => ({
  id: r.id,
  chapterId: r.chapter_id,
  panelIndex: r.panel_index,
  bboxX1: r.bbox_x1,
  bboxY1: r.bbox_y1,
  bboxX2: r.bbox_x2,
  bboxY2: r.bbox_y2,
})

const facesFor = db.prepare('select * from panel_faces where panel_id = ?')
const asFace = (r) => ({ x1: r.x1, y1: r.y1, x2: r.x2, y2: r.y2, name: r.name })

/**
 * Only panels that actually carry dialogue are worth paying for here: a panel
 * with no bubble cannot score speaker attribution, which is the whole question.
 * Read off the stored vision results, which is also what makes `--limit` a
 * stable selection across runs rather than a different 12 panels each time.
 */
const withDialogue = db
  .prepare(
    `select p.panel_index
     from panels p
     join vision_results v on v.panel_id = p.id
     where p.chapter_id = ?
       and coalesce(v.character_dialogue, '') != ''
     group by p.panel_index
     order by p.panel_index`,
  )
  .all(chapter.id)
  .map((r) => r.panel_index)

// Labelled panels come FIRST and are never trimmed by --limit: they are the
// only ones that can score attribution, so a run that spent money and cut them
// would measure nothing. Unlabelled dialogue panels fill the rest — they still
// contribute recall, cost and latency, and they keep the batch size realistic.
const truth = fs.existsSync(TRUTH_PATH) ? JSON.parse(fs.readFileSync(TRUTH_PATH, 'utf8')) : {}
const labelled = Object.keys(truth)
  .filter((k) => /^\d+$/.test(k))
  .map(Number)

const dialoguePanels = allPanels.filter((p) => withDialogue.includes(p.panel_index))
const chosen = [
  ...dialoguePanels.filter((p) => labelled.includes(p.panel_index)),
  ...dialoguePanels.filter((p) => !labelled.includes(p.panel_index)),
]
  .slice(0, Math.max(LIMIT, labelled.length))
  .sort((a, b) => a.panel_index - b.panel_index)
  .map(asPanel)

if (chosen.length === 0) throw new Error('no panels with dialogue — has vision run on this chapter?')

console.log(`${SERIES} #${CHAPTER}: ${chosen.length} dialogue panels ` + `(indexes ${chosen.map((p) => p.panelIndex).join(', ')})`)

// ── encode exactly as production does ──────────────────────────────────────

const { buildFaceTagSvg } = await import(path.join(COMPILED, 'shared/media/panelAnnotate.js'))

async function encodePanel(panel) {
  const raw = await chapterSource.readRegion({
    left: panel.bboxX1,
    top: panel.bboxY1,
    width: panel.bboxX2 - panel.bboxX1,
    height: panel.bboxY2 - panel.bboxY1,
  })
  if (!raw) return null
  const cropped = await sharp(raw.data, rawInput(raw)).png().toBuffer()

  // Same resize + tag composite as shared/llm/imageEncoding.ts.
  const { data, info } = await sharp(cropped)
    .resize({ width: PANEL_MAX_PX, height: PANEL_MAX_PX * MAX_ASPECT, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toBuffer({ resolveWithObject: true })

  const faces = facesFor.all(panel.id).map(asFace)
  const tags = panelFacesToTags(panel, faces)
  const svg = buildFaceTagSvg(info.width, info.height, tags)
  const bytes = svg
    ? await sharp(data)
        .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
        .jpeg({ quality: 85 })
        .toBuffer()
    : data

  return {
    panelId: panel.panelIndex,
    sentWidth: info.width,
    sentHeight: info.height,
    dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`,
    taggedNames: tags.map((t) => t.name),
    bytes,
  }
}

console.log('encoding panels...')
const encoded = []
for (const p of chosen) {
  const e = await encodePanel(p)
  if (e) encoded.push(e)
}

if (has('dump-panels')) {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  for (const e of encoded) {
    fs.writeFileSync(path.join(OUT_DIR, `panel-${String(e.panelId).padStart(3, '0')}.jpg`), e.bytes)
  }
  console.log(`wrote ${encoded.length} panel crops to ${OUT_DIR}/ — label them into ${TRUTH_PATH}`)
  process.exit(0)
}

// ── pricing, from the API ──────────────────────────────────────────────────

const pricing = new Map()
{
  const res = await fetch('https://openrouter.ai/api/v1/models')
  const body = await res.json()
  for (const m of body.data) {
    pricing.set(m.id, {
      prompt: Number(m.pricing?.prompt ?? 0),
      completion: Number(m.pricing?.completion ?? 0),
      image: Number(m.pricing?.image ?? 0),
    })
  }
}

// ── the call ───────────────────────────────────────────────────────────────

/**
 * Last-resort scan for a `panels` array when the schema refused the response.
 * Never used to call a model "working" — only to report WHY it failed.
 */
function looseParse(text) {
  const body = String(text || '').replace(/```(?:json)?/gi, '')
  const start = body.indexOf('{')
  for (let end = body.length; end > start; end = body.lastIndexOf('}', end - 1)) {
    try {
      const v = JSON.parse(body.slice(start, end + 1))
      if (Array.isArray(v?.panels)) return v
    } catch {
      // keep shrinking
    }
  }
  return null
}

/** buildBatchParts' PromptPart[] -> OpenAI-shaped content array. */
const toContent = (parts) =>
  parts.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.image_url.url } }))

async function runModel(model, batch, structured = true, attempt = 0) {
  const parts = [{ type: 'text', text: PANEL_VISION_SYSTEM }, ...buildBatchParts(batch, '', false)]
  const started = Date.now()
  let res
  // A hung request must not cost the run. o4-mini sat on a 2-panel batch for
  // 18 minutes with the connection open and no bytes; without this the whole
  // eval waits on it forever. A model that cannot answer in REQUEST_TIMEOUT_MS
  // is not a candidate for an inline pipeline stage anyway.
  const abort = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const local = isLocal(model)
  try {
    res = await fetch(local ? LMSTUDIO_URL : 'https://openrouter.ai/api/v1/chat/completions', {
      signal: abort,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(local
          ? {}
          : { Authorization: `Bearer ${KEY}`, 'HTTP-Referer': 'https://github.com/naratorApp', 'X-Title': 'naratorApp vision eval' }),
      },
      body: JSON.stringify({
        model: local ? model.slice('local/'.length) : model,
        messages: [{ role: 'user', content: toContent(parts) }],
        response_format: structured
          ? { type: 'json_schema', json_schema: { name: 'panels', strict: true, schema: JSON_SCHEMA } }
          : { type: 'json_object' },
        temperature: 0,
        max_tokens: 8000,
      }),
    })
  } catch (err) {
    const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError'
    return {
      model,
      error: timedOut ? `timeout after ${REQUEST_TIMEOUT_MS / 1000}s` : `network: ${err.message}`,
      ms: Date.now() - started,
    }
  }
  const ms = Date.now() - started
  // A rate limit is a fact about the provider's free capacity right now, not
  // about the model's ability to read a page. Backing off keeps a 429 from
  // being scored as a failure — which is what happened to qwen2.5-vl-72b on
  // the first full run.
  if (res.status === 429 && attempt < 3) {
    const wait = 4000 * 2 ** attempt
    process.stdout.write(`429, retrying in ${wait / 1000}s ... `)
    await new Promise((r) => setTimeout(r, wait))
    const retry = await runModel(model, batch, structured, attempt + 1)
    return { ...retry, ms: retry.ms + ms }
  }

  const body = await res.json().catch(() => null)
  if (!res.ok || !body) {
    // A provider that cannot do json_schema gets one retry on json_object —
    // which is exactly what generateStructured falls back to in production for
    // models without tool-calling. Recorded, because it is a real difference.
    const msg = JSON.stringify(body ?? '').toLowerCase()
    if (structured && (msg.includes('json_schema') || msg.includes('response_format') || msg.includes('structured'))) {
      const retry = await runModel(model, batch, false)
      return { ...retry, ms: retry.ms + ms, fellBackToJsonObject: true }
    }
    return { model, error: `http ${res.status}: ${JSON.stringify(body)?.slice(0, 300)}`, ms }
  }
  if (body.error) return { model, error: `api: ${JSON.stringify(body.error).slice(0, 300)}`, ms }

  // Some providers return content as an array of parts rather than a string,
  // and reasoning models put the answer after a `reasoning` field.
  const raw = body.choices?.[0]?.message?.content ?? ''
  const text = Array.isArray(raw)
    ? raw.map((p) => (typeof p === 'string' ? p : (p?.text ?? ''))).join('')
    : typeof raw === 'string'
      ? raw
      : JSON.stringify(raw)
  const usage = body.usage ?? {}

  // Validated against the SAME zod schema the vision stage uses, so a model
  // that would be rejected in production is rejected here. `looseParse` is only
  // a diagnostic: it separates "returned nothing usable" from "returned the
  // right content in a shape the schema refuses", which are different problems.
  const strict = text ? extractJson(PanelVisionBatchSchema, text) : null
  const loose = strict ? null : looseParse(text)
  const parsed = strict ?? loose

  return {
    model,
    ms,
    text,
    schemaOk: !!strict,
    panels: parsed?.panels ?? null,
    usage: {
      prompt: usage.prompt_tokens ?? 0,
      completion: usage.completion_tokens ?? 0,
    },
    // OpenRouter reports the actual charge for the call; keep it alongside the
    // price-list computation so a mismatch is visible rather than assumed away.
    reportedCost: usage.cost ?? null,
  }
}

// ── scoring ────────────────────────────────────────────────────────────────

/** `panel_id` as a number, whether the model sent 3, "3" or "Panel 3". */
function panelIdOf(p) {
  const v = p?.panel_id
  if (typeof v === 'number') return v
  const m = /(\d+)/.exec(String(v ?? ''))
  return m ? Number(m[1]) : NaN
}

/** "Rhea: get up" / "Rhea (thinking): ..." -> speaker key. */
function speakersOf(dialogue) {
  const out = []
  for (const line of String(dialogue || '').split('\n')) {
    const m = /^\s*([^:]{1,40}?)\s*(?:\(([^)]*)\))?\s*:/.exec(line)
    if (m) out.push(m[1].trim().toLowerCase())
  }
  return out
}

const norm = (s) =>
  String(s)
    .trim()
    .toLowerCase()
    .replace(/^(mr|mrs|ms|signore?a?|don)\.?\s+/, '')

/** A truth entry is one label or a list of acceptable ones (unnamed figures). */
const accepts = (want, got) =>
  (Array.isArray(want) ? want : [want])
    .map(norm)
    .some((w) => w === got || (w.length > 3 && got.includes(w)) || (got.length > 3 && w.includes(got)))

function scorePanel(panelTruth, out) {
  const expected = panelTruth.speakers ?? []
  const pool = speakersOf(out?.character_dialogue).map(norm)
  let hit = 0
  for (const want of expected) {
    const i = pool.findIndex((g) => accepts(want, g))
    if (i >= 0) {
      hit++
      pool.splice(i, 1)
    }
  }
  return { expected: expected.length, hit, spurious: pool.length }
}

/**
 * Did the model keep the drawn-in sound effects OUT of character_dialogue?
 * "HEH"/"SPLASH" arriving as a spoken line is the failure the prompt's
 * THE EVENT, NOT THE TEXT section exists to prevent.
 */
function sfxLeak(panelTruth, out) {
  const dialogue = String(out?.character_dialogue || '').toLowerCase()
  return (panelTruth.sfx ?? []).filter((s) => dialogue.includes(String(s).toLowerCase())).length
}

/** Interior bubbles must be marked (thinking); scored only where truth says so. */
function thinkingScore(panelTruth, out) {
  const idx = panelTruth.thinking ?? []
  if (idx.length === 0) return null
  const marked = (String(out?.character_dialogue || '').match(/\(thinking\)/gi) ?? []).length
  return { want: idx.length, got: Math.min(marked, idx.length) }
}

// ── run ────────────────────────────────────────────────────────────────────

const batches = []
for (let i = 0; i < encoded.length; i += BATCH_SIZE) batches.push(encoded.slice(i, i + BATCH_SIZE))

const results = []

// Re-score the saved responses instead of re-calling the models. Every raw
// panel is already in tools/eval-out/vision-eval.json, so a scoring bug costs a
// second of CPU to fix rather than another paid run.
if (has('rescore')) {
  const prev = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'vision-eval.json'), 'utf8'))
  for (const r of prev.results) {
    r.scored = { expected: 0, hit: 0, spurious: 0, panels: 0 }
    r.sfxLeaks = 0
    r.thinking = { want: 0, got: 0 }
    const byId = new Map((r.raw ?? []).map((p) => [panelIdOf(p), p]))
    for (const info of encoded) {
      const out = byId.get(info.panelId)
      const t = truth[String(info.panelId)]
      if (!t) continue
      const sc = scorePanel(t, out)
      r.scored.expected += sc.expected
      r.scored.hit += sc.hit
      r.scored.spurious += sc.spurious
      r.scored.panels++
      r.sfxLeaks += sfxLeak(t, out)
      const th = thinkingScore(t, out)
      if (th) {
        r.thinking.want += th.want
        r.thinking.got += th.got
      }
    }
  }
  results.push(...prev.results)
  MODELS.length = 0
}

for (const model of MODELS) {
  process.stdout.write(`\n${model}\n`)
  const perModel = {
    model,
    ms: 0,
    promptTokens: 0,
    completionTokens: 0,
    reportedCost: 0,
    panelsReturned: 0,
    errors: [],
    scored: { expected: 0, hit: 0, spurious: 0, panels: 0 },
    sfxLeaks: 0,
    schemaMisses: 0,
    thinking: { want: 0, got: 0 },
    dialogueRecall: { withDialogue: 0, panels: 0 },
    raw: [],
  }

  for (const [i, batch] of batches.entries()) {
    process.stdout.write(`  batch ${i + 1}/${batches.length} ... `)
    const r = await runModel(model, batch)
    perModel.ms += r.ms
    if (r.error) {
      perModel.errors.push(r.error)
      process.stdout.write(`FAIL ${r.error.slice(0, 90)}\n`)
      continue
    }
    perModel.promptTokens += r.usage.prompt
    perModel.completionTokens += r.usage.completion
    if (r.reportedCost != null) perModel.reportedCost += r.reportedCost

    if (!r.panels) {
      perModel.errors.push(`unparseable response (${r.text.length} chars)`)
      process.stdout.write(`FAIL unparseable\n`)
      continue
    }
    if (!r.schemaOk) {
      perModel.schemaMisses++
      perModel.errors.push('response needed loose parsing — production schema would reject it')
    }
    perModel.panelsReturned += r.panels.length
    perModel.raw.push(...r.panels)

    // Coerce the key: gpt-5-mini/o4-mini/luna-pro answer panel_id as the STRING
    // "Panel 3" where the schema asks for the number 3. Production's zod would
    // reject that outright, but scoring them 0% for it measures the wrapper and
    // not the reading — the dialogue underneath was correct. schemaMisses still
    // records that they broke the contract.
    const byId = new Map(r.panels.map((p) => [panelIdOf(p), p]))
    for (const info of batch) {
      const out = byId.get(info.panelId)
      perModel.dialogueRecall.panels++
      if (String(out?.character_dialogue || '').trim()) perModel.dialogueRecall.withDialogue++
      const t = truth[String(info.panelId)]
      if (!t) continue
      const s = scorePanel(t, out)
      perModel.scored.expected += s.expected
      perModel.scored.hit += s.hit
      perModel.scored.spurious += s.spurious
      perModel.scored.panels++
      perModel.sfxLeaks += sfxLeak(t, out)
      const th = thinkingScore(t, out)
      if (th) {
        perModel.thinking.want += th.want
        perModel.thinking.got += th.got
      }
    }
    process.stdout.write(`ok ${r.panels.length} panels, ${r.ms}ms\n`)
  }

  const price = pricing.get(model)
  perModel.listCost = isLocal(model)
    ? 0
    : price
      ? perModel.promptTokens * price.prompt + perModel.completionTokens * price.completion
      : null
  results.push(perModel)

  // Persist after EVERY model. Round 2 lost eight models' worth of paid-for
  // results to one hung request because scoring only reached disk at the end.
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(
    path.join(OUT_DIR, 'vision-eval.json'),
    JSON.stringify({ series: SERIES, chapter: CHAPTER, panels: chosen.map((p) => p.panelIndex), results }, null, 2),
  )
}

// ── report ─────────────────────────────────────────────────────────────────

const panelsRun = encoded.length
const chapterPanels = allPanels.length

console.log(`\n${'='.repeat(112)}`)
console.log(`vision model eval — ${SERIES} #${CHAPTER}, ${panelsRun} dialogue panels, batches of ${BATCH_SIZE}, ${PANEL_MAX_PX}px`)
console.log(`ground truth: ${Object.keys(truth).length} labelled panels`)
console.log('='.repeat(112))
console.log(
  `${'model'.padEnd(40)}${'spk acc'.padStart(9)}${'spur'.padStart(6)}${'sfx'.padStart(5)}${'think'.padStart(7)}` +
    `${'dlg'.padStart(6)}${'ret'.padStart(5)}${'s/batch'.padStart(9)}${'$/chapter'.padStart(11)}${'  notes'}`,
)
console.log('-'.repeat(112))

const sorted = [...results].sort((a, b) => {
  const acc = (r) => (r.scored.expected ? r.scored.hit / r.scored.expected : -1)
  return acc(b) - acc(a)
})

for (const r of sorted) {
  const acc = r.scored.expected ? ((r.scored.hit / r.scored.expected) * 100).toFixed(0) + '%' : '—'
  const spur = r.scored.panels ? (r.scored.spurious / r.scored.panels).toFixed(2) : '—'
  const dlg = r.dialogueRecall.panels ? ((r.dialogueRecall.withDialogue / r.dialogueRecall.panels) * 100).toFixed(0) + '%' : '—'
  // Scale the measured cost to a whole chapter of this size.
  const perChapter = r.listCost != null ? (r.listCost / Math.max(1, panelsRun)) * chapterPanels : null
  const note = r.errors.length ? `${r.errors.length} error(s): ${r.errors[0].slice(0, 40)}` : ''
  const think = r.thinking.want ? `${r.thinking.got}/${r.thinking.want}` : '—'
  console.log(
    `${r.model.padEnd(40)}${acc.padStart(9)}${spur.padStart(6)}${String(r.sfxLeaks).padStart(5)}${think.padStart(7)}` +
      `${dlg.padStart(6)}${String(r.panelsReturned).padStart(5)}${(r.ms / 1000 / Math.max(1, batches.length)).toFixed(1).padStart(9)}` +
      `${(perChapter != null ? '$' + perChapter.toFixed(4) : '—').padStart(11)}  ${note}`,
  )
}

console.log('-'.repeat(112))
console.log(
  'spk acc  = share of ground-truth speaker attributions the model got right (the headline number)\n' +
    'spurious = extra speakers per labelled panel that the page does not support (invented attributions)\n' +
    'sfx      = drawn-in sound effects ("SPLASH", "HEH") wrongly reported as spoken dialogue — lower is better\n' +
    'think    = interior/spiky bubbles correctly marked (thinking)\n' +
    'dlg      = share of panels the model reported ANY dialogue for (all of these panels have some)\n' +
    'ret      = panels returned across all batches; below the panel count means dropped panels\n' +
    `$/chapter= list price x measured tokens, scaled from ${panelsRun} panels to this chapter's ${chapterPanels}`,
)

fs.mkdirSync(OUT_DIR, { recursive: true })
const outPath = path.join(OUT_DIR, 'vision-eval.json')
fs.writeFileSync(outPath, JSON.stringify({ series: SERIES, chapter: CHAPTER, panels: chosen.map((p) => p.panelIndex), results }, null, 2))
console.log(`\nfull responses: ${outPath}`)

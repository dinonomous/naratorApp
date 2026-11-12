/**
 * Replays the vision stage's batches on ONE chapter against any OpenRouter model,
 * and writes what came back next to the baseline. It never touches the app DB's
 * vision_results and never writes the llm_calls ledger.
 *
 *   pnpm exec tsc -p tools/evals/tsconfig.json
 *   OPENROUTER_API_KEY=… node node_modules/.cache/evals/tools/evals/vision-compare.js \
 *     --db /path/to/COPY-of-app.db --label luna --model openai/gpt-6-luna [--reasoning default|minimal|low|medium|high]
 *     [--batches all|2,4,10] [--concurrency 4] [--no-temperature] [--method jsonSchema|functionCalling]
 *
 * Runs under PLAIN node (node:sqlite, sharp's N-API build): better-sqlite3 needs
 * Electron's ABI and sharp segfaults under Electron-as-node. The prompt, schema, image encoding, face tags and CONTEXT panel
 * are the app's own code, so a model sees exactly what production would send.
 * Deliberately NOT the app's retry/repair path: a malformed reply is recorded as
 * a failure, because how often a model needs repairing is part of what is measured.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { ChatOpenAI } from '@langchain/openai'
import type { AIMessage } from '@langchain/core/messages'
import { PANEL_VISION_SYSTEM, PanelVisionBatchSchema, buildBatchParts, type BatchInfoItem } from '../../main/features/vision/panelVision'
import { encodePanelImage } from '../../main/shared/llm/imageEncoding'
import { chatMessages } from '../../main/shared/llm/structured'
import { panelFacesToTags } from '../../main/shared/media/panelAnnotate'
import { openStoredChapter } from './chapterSources'
import { rawInput } from '../../main/shared/media/rawImage'

const { DatabaseSync } = require('node:sqlite')

const arg = (name: string, fallback?: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  const v = i >= 0 ? process.argv[i + 1] : fallback
  if (v === undefined) throw new Error(`missing --${name}`)
  return v
}

const label = arg('label')
const model = arg('model')
const reasoning = arg('reasoning', 'default')
const batchArg = arg('batches', 'all')
const concurrency = Number(arg('concurrency', '4'))
// Some reasoning models (GPT-6 Luna) accept no temperature; with require_parameters that is a routing 404.
const noTemperature = process.argv.includes('--no-temperature')
// Models without json_schema support (Gemma 4 on OpenRouter) 404 under require_parameters; tool calling still works.
const method = arg('method', 'jsonSchema') as 'jsonSchema' | 'functionCalling'
const baselinePath = path.join(process.cwd(), 'tools/baselines/vision-ch37-gemini-3.8-flash.json')
const outPath = path.join(process.cwd(), `tools/baselines/vision-ch37-${label}.json`)

const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as {
  chapter: { id: number }
  run: { batches: { batch: number; panels: number[]; contextPanel: number | null }[] }
  panels: { panelIndex: number; panelDbId: number }[]
}
const wanted = batchArg === 'all' ? null : new Set(batchArg.split(',').map(Number))
const batches = baseline.run.batches.filter((b) => !wanted || wanted.has(b.batch))

const db = new DatabaseSync(arg('db'), { readOnly: true })
const storageRoot = path.join(os.homedir(), '.config/my-nextron-app (development)/storage')
const chapterSource = openStoredChapter(db, baseline.chapter.id, storageRoot)
const panelRow = db.prepare('SELECT id, panel_index, bbox_x1, bbox_y1, bbox_x2, bbox_y2 FROM panels WHERE id = ?')
const faceRows = db.prepare("SELECT x1, y1, x2, y2, name FROM panel_faces WHERE panel_id = ? AND name IS NOT NULL AND name <> ''")
const dbIdOf = new Map(baseline.panels.map((p) => [p.panelIndex, p.panelDbId]))

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-compare-'))
type Encoded = BatchInfoItem & { panelDbId: number }
const encodedCache = new Map<number, Promise<Encoded>>()

/** The app's own crop (clamped bbox, PNG) -> encodePanelImage with the castId tags. */
function encodePanel(panelIndex: number): Promise<Encoded> {
  let hit = encodedCache.get(panelIndex)
  if (!hit) {
    hit = (async () => {
      const row = panelRow.get(dbIdOf.get(panelIndex))
      const source = await chapterSource
      const raw = await source.readRegion({
        left: row.bbox_x1,
        top: row.bbox_y1,
        width: row.bbox_x2 - row.bbox_x1,
        height: row.bbox_y2 - row.bbox_y1,
      })
      if (!raw) throw new Error(`Panel ${row.id} has an empty image rectangle`)
      const file = path.join(scratch, `${row.id}.png`)
      fs.writeFileSync(file, await sharp(raw.data, rawInput(raw)).png().toBuffer())
      const tags = panelFacesToTags(
        { bboxX1: row.bbox_x1, bboxY1: row.bbox_y1, bboxX2: row.bbox_x2, bboxY2: row.bbox_y2 },
        faceRows.all(row.id),
      )
      const encoded = await encodePanelImage(file, 768, tags)
      return {
        panelDbId: row.id,
        panelId: row.panel_index,
        sentWidth: encoded?.sentWidth ?? 0,
        sentHeight: encoded?.sentHeight ?? 0,
        dataUrl: encoded?.dataUrl ?? null,
      }
    })()
    encodedCache.set(panelIndex, hit)
  }
  return hit
}

async function providersEnforcingSchema(): Promise<string[] | null> {
  const res = await fetch(`https://openrouter.ai/api/v1/models/${model}/endpoints`)
  if (!res.ok) return null
  const endpoints =
    ((await res.json()) as { data?: { endpoints?: { tag?: string; supported_parameters?: string[] }[] } }).data?.endpoints ?? []
  const slugs = [
    ...new Set(
      endpoints
        .filter((e) => e.supported_parameters?.includes('structured_outputs'))
        .map((e) => (e.tag ?? '').split('/')[0])
        .filter(Boolean),
    ),
  ]
  return slugs.length ? slugs : null
}

interface CallRecord {
  batch: number
  panels: number[]
  ok: boolean
  attempts: number
  latencyMs: number
  inputTokens: number
  outputTokens: number
  reasoningTokens: number
  costUsd: number | null
  costMissing?: boolean
  servedBy: string | null
  error?: string
  rawText?: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const textOf = (m: AIMessage) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))

async function main() {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) throw new Error('OPENROUTER_API_KEY not set')
  const only = await providersEnforcingSchema()
  const llm = new ChatOpenAI({
    model,
    apiKey,
    ...(noTemperature ? {} : { temperature: 0 }),
    maxRetries: 0,
    timeout: 900_000,
    configuration: { baseURL: 'https://openrouter.ai/api/v1' },
    modelKwargs: {
      provider: { require_parameters: true, ...(only ? { only } : {}) },
      usage: { include: true },
      ...(reasoning === 'default' ? {} : { reasoning: { effort: reasoning } }),
    },
  })
  const structured = llm.withStructuredOutput(PanelVisionBatchSchema, { method, includeRaw: true })
  console.log(
    `[${label}] ${model} reasoning=${reasoning} batches=${batches.map((b) => b.batch).join(',')} hosts=${only?.join('|') ?? 'unpinned'}`,
  )

  const facts = new Map<number, Record<string, unknown>>()
  const calls: CallRecord[] = []
  const queue = [...batches]

  async function runBatch(b: (typeof batches)[number]) {
    const items = (await Promise.all(b.panels.map(encodePanel))).sort((a, c) => a.panelId - c.panelId)
    const context = b.contextPanel ? await encodePanel(b.contextPanel) : null
    const content = buildBatchParts(items, context, items[0].panelId === 1)
    const messages = chatMessages(content as never, PANEL_VISION_SYSTEM)
    const expected = items.map((i) => i.panelId)
    const rec: CallRecord = {
      batch: b.batch,
      panels: expected,
      ok: false,
      attempts: 0,
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      costUsd: null,
      servedBy: null,
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      rec.attempts = attempt
      const started = Date.now()
      try {
        const { raw, parsed } = (await structured.invoke(messages)) as {
          raw: AIMessage
          parsed: { panels: Record<string, unknown>[] } | null
        }
        rec.latencyMs += Date.now() - started
        const usage = raw.usage_metadata
        rec.inputTokens += usage?.input_tokens ?? 0
        rec.outputTokens += usage?.output_tokens ?? 0
        rec.reasoningTokens += usage?.output_token_details?.reasoning ?? 0
        const meta = raw.response_metadata as { usage?: { cost?: number }; provider?: string }
        // Billed cost as reported by the API. Absent stays null: never counted as $0.
        if (typeof meta.usage?.cost === 'number') rec.costUsd = (rec.costUsd ?? 0) + meta.usage.cost
        else rec.costMissing = true
        rec.servedBy = meta.provider ?? rec.servedBy
        const got = new Set((parsed?.panels ?? []).map((p) => Number(p.panel_id)))
        if (parsed && expected.every((id) => got.has(id))) {
          for (const p of parsed.panels) if (expected.includes(Number(p.panel_id))) facts.set(Number(p.panel_id), p)
          rec.ok = true
        } else {
          rec.error = parsed ? `reply missing panels ${expected.filter((id) => !got.has(id)).join(',')}` : 'reply did not match the schema'
          rec.rawText = textOf(raw).slice(0, 4000)
        }
        break
      } catch (err) {
        rec.latencyMs += Date.now() - started
        const msg = err instanceof Error ? err.message : String(err)
        rec.error = msg.slice(0, 300)
        if (!msg.includes('429') && !msg.includes('RESOURCE_EXHAUSTED')) break
        await sleep(15_000)
      }
    }
    console.log(
      `[${label}] batch ${b.batch}: ${rec.ok ? 'ok' : 'FAILED ' + rec.error} in=${rec.inputTokens} out=${rec.outputTokens} reasoning=${rec.reasoningTokens} billed $${rec.costUsd?.toFixed(5) ?? 'n/a'} ${(rec.latencyMs / 1000).toFixed(1)}s`,
    )
    calls.push(rec)
  }

  const t0 = Date.now()
  await Promise.all(
    Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
      for (let b = queue.shift(); b; b = queue.shift()) await runBatch(b)
    }),
  )
  const wallMs = Date.now() - t0

  calls.sort((a, b) => a.batch - b.batch)
  const sum = (k: 'inputTokens' | 'outputTokens' | 'reasoningTokens') => calls.reduce((a, c) => a + c[k], 0)
  const cost = calls.reduce((a, c) => a + (c.costUsd ?? 0), 0)
  const panels = [...facts.keys()]
    .sort((a, b) => a - b)
    .map((idx) => {
      const f = facts.get(idx) as Record<string, unknown>
      return {
        panelIndex: idx,
        scene: f.scene ?? '',
        continuity: f.continuity ?? '',
        environment: f.environment ?? '',
        characterDialogue: f.character_dialogue ?? '',
        isMeaningful: f.is_meaningful ?? true,
        skipReason: f.skip_reason ?? null,
      }
    })
  const out = {
    label,
    model,
    reasoning,
    capturedAt: new Date().toISOString(),
    hosts: only,
    batchesRun: batches.map((b) => b.batch),
    summary: {
      batchCalls: calls.length,
      failedBatches: calls.filter((c) => !c.ok).map((c) => c.batch),
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      reasoningTokens: sum('reasoningTokens'),
      billedCostUsd: +cost.toFixed(6),
      callsWithoutBilledCost: calls.filter((c) => c.costMissing).map((c) => c.batch),
      wallSeconds: +(wallMs / 1000).toFixed(1),
      medianCallSeconds: +([...calls].map((c) => c.latencyMs).sort((a, b) => a - b)[Math.floor(calls.length / 2)] / 1000).toFixed(1),
    },
    calls,
    panels,
  }
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2))
  console.log(`[${label}] wrote ${path.relative(process.cwd(), outPath)}`, JSON.stringify(out.summary))
  fs.rmSync(scratch, { recursive: true, force: true })
}

main().catch((err) => {
  console.error(err)
  fs.rmSync(scratch, { recursive: true, force: true })
  process.exit(1)
})

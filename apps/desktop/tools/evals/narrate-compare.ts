/**
 * Runs one model over a chapter's narrate prompts, batch by batch (each batch's continuity
 * hint is that model's OWN prose from the batches before), and records billed cost.
 * Writes tools/baselines/narrate-out/<chapterId>/<label>/{batch-N.txt,result.json}.
 *
 *   OPENROUTER_API_KEY=… node node_modules/.cache/evals/tools/evals/narrate-compare.js \
 *     --chapter mafia-nanny-ch37-witness --label glm-5.3 --model z-ai/glm-5.3 [--batches 1,2] [--thinking off|low]
 *
 * Sampling is the mode's own (temperature/top_p). Models that reject temperature (Sonnet 5,
 * GPT-6) get a 404 under require_parameters; that run is retried once without sampling and
 * the result says so. Thinking "off" uses the app's none -> minimal -> omitted ladder.
 * Only the prose is compared: the tag pass that splits it across panels is not run.
 */
import fs from 'node:fs'
import path from 'node:path'
import { ChatOpenAI } from '@langchain/openai'
import { HumanMessage, SystemMessage, type AIMessage } from '@langchain/core/messages'
import { learnOffStep, nextOffStep, offStepFor, reasoningForStep, setReasoning } from '../../main/shared/llm/reasoning'
import { fillContinuity, wordCount, type ChapterPrompts } from './narrateHarness'

const arg = (name: string, fallback?: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  const v = i >= 0 ? process.argv[i + 1] : fallback
  if (v === undefined) throw new Error(`missing --${name}`)
  return v
}
const chapterId = arg('chapter'),
  label = arg('label'),
  model = arg('model'),
  thinking = arg('thinking', 'off')
const only = arg('batches', 'all') === 'all' ? null : new Set(arg('batches').split(',').map(Number))
const chapters: ChapterPrompts[] = JSON.parse(fs.readFileSync('tools/baselines/narrate-prompts.json', 'utf8'))
const chapter = chapters.find((c) => c.id === chapterId)
if (!chapter) throw new Error(`unknown chapter ${chapterId}`)
const outDir = path.join('tools/baselines/narrate-out', chapterId, label)
fs.mkdirSync(outDir, { recursive: true })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function makeLlm(withSampling: boolean, step: ReturnType<typeof offStepFor> | null) {
  const reasoning = step ? reasoningForStep(step) : thinking === 'default' ? undefined : { effort: thinking }
  return new ChatOpenAI({
    model,
    apiKey: process.env.OPENROUTER_API_KEY,
    maxRetries: 0,
    timeout: 900_000,
    ...(withSampling ? { temperature: chapter!.sampling.temperature, topP: chapter!.sampling.topP } : {}),
    configuration: { baseURL: 'https://openrouter.ai/api/v1' },
    modelKwargs: { provider: { require_parameters: true }, usage: { include: true }, ...(reasoning ? { reasoning } : {}) },
  })
}

async function main() {
  let withSampling = true
  let step = thinking === 'off' ? offStepFor(model) : null
  let llm = makeLlm(withSampling, step)
  const spoken = [...chapter!.seedSpokenSoFar]
  const calls: Record<string, unknown>[] = []
  let notes: string[] = []

  for (const b of chapter!.batches) {
    if (only && !only.has(b.batch)) {
      const f = path.join(outDir, `batch-${b.batch}.txt`)
      if (fs.existsSync(f)) spoken.push(fs.readFileSync(f, 'utf8').trim())
      continue
    }
    const prompt = fillContinuity(b.prompt, spoken)
    let rec: Record<string, unknown> | null = null
    for (let attempt = 0; attempt < 6 && !rec; attempt++) {
      const t0 = Date.now()
      try {
        const r = (await llm.invoke([
          ...(chapter!.system ? [new SystemMessage(chapter!.system)] : []),
          new HumanMessage(prompt),
        ])) as AIMessage
        const text = (
          typeof r.content === 'string'
            ? r.content
            : (r.content as { type: string; text?: string }[])
                .filter((x) => x.type === 'text')
                .map((x) => x.text ?? '')
                .join('')
        ).trim()
        const u = r.usage_metadata,
          meta = r.response_metadata as { usage?: { cost?: number }; provider?: string }
        fs.writeFileSync(path.join(outDir, `batch-${b.batch}.txt`), text)
        spoken.push(text)
        rec = {
          batch: b.batch,
          panels: b.panelIds.length,
          wordBudget: b.wordBudget,
          words: wordCount(text),
          sec: +((Date.now() - t0) / 1000).toFixed(1),
          inputTokens: u?.input_tokens,
          cachedTokens: u?.input_token_details?.cache_read ?? 0,
          outputTokens: u?.output_tokens,
          reasoningTokens: u?.output_token_details?.reasoning ?? 0,
          billedUsd: meta.usage?.cost ?? null,
          servedBy: meta.provider ?? null,
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        // OpenRouter answers "No endpoints found" for BOTH a rejected temperature and a missing
        // `reasoning` parameter. Blame the sampling first: blaming reasoning first silently ran GPT-6 Sol
        // with its default thinking ON (7,247 hidden tokens on one chapter).
        if (/no endpoints found/i.test(msg) && withSampling) {
          withSampling = false
          llm = makeLlm(false, step)
          notes.push('model rejected temperature/top_p: ran WITHOUT the mode sampling')
          continue
        }
        const down = step ? nextOffStep(step, err) : null
        if (down) {
          step = down
          learnOffStep(model, down)
          setReasoning(llm as never, reasoningForStep(down))
          notes.push(`thinking-off stepped down to ${down}`)
          continue
        }
        if (/429|RESOURCE_EXHAUSTED/.test(msg)) {
          await sleep(20_000)
          continue
        }
        rec = { batch: b.batch, FAILED: msg.slice(0, 200) }
      }
    }
    calls.push(rec ?? { batch: b.batch, FAILED: 'gave up after retries' })
    console.log(`[${label}] batch ${b.batch}/${chapter!.batches.length}:`, JSON.stringify(rec))
    if (rec && 'FAILED' in rec) break
  }

  const ok = calls.filter((c) => !('FAILED' in c))
  const sum = (k: string) => ok.reduce((a, c) => a + ((c[k] as number) ?? 0), 0)
  const summary = {
    chapter: chapterId,
    label,
    model,
    thinking,
    samplingUsed: withSampling ? chapter!.sampling : 'none (model rejected it)',
    notes: [...new Set(notes)],
    batchesRun: ok.length,
    failed: calls.length - ok.length,
    words: sum('words'),
    wordBudget: sum('wordBudget'),
    inputTokens: sum('inputTokens'),
    cachedTokens: sum('cachedTokens'),
    outputTokens: sum('outputTokens'),
    reasoningTokens: sum('reasoningTokens'),
    billedUsd: +sum('billedUsd').toFixed(5),
    seconds: +sum('sec').toFixed(1),
  }
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ summary, calls }, null, 2))
  console.log(`[${label}] DONE`, JSON.stringify(summary))
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

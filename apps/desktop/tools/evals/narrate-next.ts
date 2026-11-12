/**
 * Prints the exact narrate prompt for one batch, with the continuity hint filled from the
 * prose a model already wrote for the earlier batches, exactly as the app does.
 *
 *   node node_modules/.cache/evals/tools/evals/narrate-next.js <chapterId> <batch> <outDir> [promptsJson]
 *
 * [promptsJson] defaults to tools/baselines/narrate-prompts.json; narrate-ab.ts writes its own. When the chapter
 * has a `system` message it is printed first as "SYSTEM:", then the batch as "USER:" (the split the app sends).
 *
 * <outDir> holds that model's own output as batch-1.txt, batch-2.txt, … so batch k reads
 * batches 1..k-1. Used by the Claude subagent; narrate-compare.ts does the same in-process.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fillContinuity, type ChapterPrompts } from './narrateHarness'

const [chapterId, batchArg, outDir, promptsFile = 'tools/baselines/narrate-prompts.json'] = process.argv.slice(2)
const chapters: ChapterPrompts[] = JSON.parse(fs.readFileSync(promptsFile, 'utf8'))
const chapter = chapters.find((c) => c.id === chapterId)
if (!chapter) throw new Error(`unknown chapter "${chapterId}"; one of ${chapters.map((c) => c.id).join(', ')}`)
const k = Number(batchArg)
const batch = chapter.batches.find((b) => b.batch === k)
if (!batch) throw new Error(`chapter ${chapterId} has batches 1..${chapter.batches.length}`)

const spoken = [...chapter.seedSpokenSoFar]
for (let i = 1; i < k; i++) {
  const file = path.join(outDir, `batch-${i}.txt`)
  if (!fs.existsSync(file)) throw new Error(`write ${file} before asking for batch ${k}`)
  spoken.push(fs.readFileSync(file, 'utf8').trim())
}
const user = fillContinuity(batch.prompt, spoken)
// A prompt with a system message prints both, marked, so the subagent sees the split the app sends.
process.stdout.write(chapter.system ? `SYSTEM:\n${chapter.system}\n\nUSER:\n${user}` : user)
process.stderr.write(
  `\n[batch ${k}/${chapter.batches.length}: ${batch.panelIds.length} panels, panel ids ${batch.panelIds[0]}-${batch.panelIds.at(-1)}, about ${batch.wordBudget} words]\n`,
)

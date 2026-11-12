import { Annotation, END, START, StateGraph } from '@langchain/langgraph'
import type { InteropZodType } from '@langchain/core/utils/types'
import { isCancelled } from '../../shared/cancel'
import { applyChunkPacing, type ChunkPacing } from './pacing'
import { cleanNarrationText } from './prompts/common'
import type { z } from 'zod'
import {
  buildTagPrompt,
  joinSegments,
  splitIntoSegments,
  TagBatchSchema,
  TagChunkOutSchema,
  type NarrationPanelFacts,
} from './prompts/narration'

/**
 * Two independently-invokable phases, run once per narration batch:
 *   narrate:  START -> narrate -> END          (prose, blind to panel boundaries)
 *   tag:      START -> tag -> postprocess -> END  (splits that prose across panels)
 *
 * They are SEPARATE graphs, not one chain, so the caller can pipeline them:
 * narrate(batch N+1) runs concurrently with tag(batch N). Measured on one
 * chapter, narrate totalled 752s against tag's 1027s — tag is the more
 * expensive half, not a cheap post-step, so overlapping them takes ~42% off
 * the stage. See narrationStage in narration.ts for the driver.
 *
 * Only narrate may WRITE text — tag extracts pieces of its prose (see
 * TAG_OUTPUT). The narrator is the one step that can overrule a wrong vision
 * fact, so a rewrite pass armed with the same facts would talk it back into
 * the error.
 *
 * Cast enrolment used to be node 3 here and is gone entirely. It ran per batch
 * and re-ran castId for the whole chapter on any change, which restarted
 * ctx.onProgress mid-run. The registry now grows from the face groups castId
 * writes — see features/cast/faceGroups.ts.
 *
 * The two phases take SEPARATE llms. narrate returns plain prose, so it is free
 * to run on a model chosen for how it writes; tag has to hold a JSON schema.
 *
 * llms/logger are injected, never imported: config.ts touches electron at
 * module load, which the plain-node graph.check.ts cannot survive.
 */

/** `system` is the rules message, sent ahead of the prompt (LLMService's TextOptions / StructuredOptions). */
interface NarrationLLM {
  generate(prompt: string, options?: { system?: string }): Promise<string>
  generateParsed<T extends Record<string, unknown>>(prompt: string, schema: InteropZodType<T>, options?: { system?: string }): Promise<T>
}

/**
 * Matches `~/core/logger`. Defaults to `console` for checks; the app must pass
 * the real logger or nothing reaches userData/logs/main.log.
 */
interface NarrationLogger {
  log(message: string): void
  warn(message: string): void
}

/**
 * `z.input`, not `z.infer`: generateParsed binds its generic to the schema's
 * input side, so `.default()` fields type as optional even though zod has
 * already filled them — hence the `?? ''` fallbacks in postprocessNode.
 */
type RawTag = z.input<typeof TagChunkOutSchema>

/**
 * A tag entry with its segment range already resolved to narrate's own words.
 * tag returns only `from`/`to`; the text is joined from the source here, which
 * is what makes it impossible for the attribution pass to alter the narration.
 */
type ResolvedTag = RawTag & { narration: string }

/**
 * The model often answers intensity 1-10 despite the documented 0.0-1.0 (113
 * of 119 panels on one chapter). Clamping would pin all of them to maximum;
 * rescaling keeps 6 meaning "strong beat". In-range values pass untouched.
 */
export function rescaleIntensity(raw: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  if (n <= 1) return n
  return n <= 10 ? n / 10 : 1
}

/**
 * Forces tag's ranges to be disjoint and in panel order.
 *
 * TAG_OUTPUT asks for non-overlapping ranges, and that was the only thing
 * enforcing it. When the model gave two panels the same range — which it does
 * exactly when the panel facts are vague enough that it can't tell where one
 * panel's content ends — `joinSegments` handed both panels the same sentences,
 * so the finished video SPEAKS them twice. That is the repeated-sentence bug,
 * and no prompt wording can make it unrepresentable; clamping can.
 *
 * Each panel starts after the previous one ended. A range left with nothing
 * (`to` below `from`, or the model's own 0/0 "cut this panel") drops out
 * entirely, same as an unassigned panel.
 */
export function clampToDisjointRanges<T extends { panel_id: number; from?: number; to?: number }>(chunks: T[]): T[] {
  let lastTo = 0
  const out: T[] = []
  for (const c of [...chunks].sort((a, b) => a.panel_id - b.panel_id)) {
    const to = Number(c.to ?? 0)
    if (!Number.isFinite(to) || to <= lastTo) continue // cut, or entirely inside what came before
    const from = Math.max(Number(c.from ?? 0) || 0, lastTo + 1)
    if (from > to) continue
    out.push({ ...c, from, to })
    lastTo = to
  }
  return out
}

/**
 * Gives every segment to some panel. Run on clampToDisjointRanges' output.
 *
 * TAG_OUTPUT asks for no stranded segments, and that was the only thing enforcing it. A segment tag
 * skips is prose narrate wrote and nobody ever hears — mid-sentence, it splices the video's audio:
 * "everything, rock, blade, | One gem on the bracelet has gone dark" lost the 30 words between them.
 * A gap joins the panel before it (the line it continues); segments before the first range join the
 * first panel. Panels tag cut entirely stay cut: only the ranges that exist grow.
 */
export function coverAllSegments<T extends { from?: number; to?: number }>(ranges: T[], segmentCount: number): T[] {
  return ranges.map((r, i) => ({
    ...r,
    from: i === 0 ? 1 : Number(r.from),
    to: i === ranges.length - 1 ? Math.max(Number(r.to), segmentCount) : Number(ranges[i + 1].from) - 1,
  }))
}

export interface NarrativeChunk extends ChunkPacing {
  panelId: number
  narration: string
  emotion: string
  intensity: number
  openHook: string | null
  resolvedHook: string | null
}

const NarrationGraphState = Annotation.Root({
  prompt: Annotation<string>,
  /** narrate's system message (the contract); tag builds its own. */
  system: Annotation<string>,
  /** Panel ids (panelIndex, matches vision's panel_id) expected in this batch. */
  expectedIds: Annotation<number[]>,
  /** Panel DB ids (panels.id) for the same batch — what panelFacesRepo needs. */
  panelDbIds: Annotation<number[]>,
  knownNames: Annotation<string[]>,
  openHooks: Annotation<string[]>,
  /** The same facts node 1's prompt was built from — tag needs them too, to align prose to panels. */
  panelFacts: Annotation<NarrationPanelFacts[]>,
  seriesSlug: Annotation<string>,

  narratedText: Annotation<string>,
  tagByPanel: Annotation<Map<number, ResolvedTag>>,
  castResult: Annotation<{ enrolledNames: string[]; anyChange: boolean }>,
  finalChunks: Annotation<NarrativeChunk[]>,
})

type NarrationGraphStateT = typeof NarrationGraphState.State

async function narrateNode(
  state: NarrationGraphStateT,
  llm: NarrationLLM,
  signal: AbortSignal,
  logger: NarrationLogger,
): Promise<Partial<NarrationGraphStateT>> {
  signal.throwIfAborted()
  // llm.generate() already retries transport failures internally
  // (LLMService.callWithRetry) — no second retry loop here. A failure that
  // survives that still shouldn't lose the chapter, so it degrades to an
  // empty batch (same as tag below) instead of throwing.
  try {
    logger.log('[Narration Stage] LLM generation...')
    const text = await llm.generate(state.prompt, { system: state.system })
    logger.log(`[Narration Stage] narrate output:\n${text}`)
    return { narratedText: text }
  } catch (err) {
    if (isCancelled(err)) throw err
    const message = err instanceof Error ? err.message : String(err)
    logger.warn(`[Narration Stage] narrate failed for this batch (skipping): ${message}`)
    return { narratedText: '' }
  }
}

async function tagNode(
  state: NarrationGraphStateT,
  llm: NarrationLLM,
  signal: AbortSignal,
  logger: NarrationLogger,
): Promise<Partial<NarrationGraphStateT>> {
  if (!state.narratedText.trim()) return { tagByPanel: new Map() }
  signal.throwIfAborted()

  try {
    const { system, user } = buildTagPrompt(state.narratedText, state.panelFacts, state.openHooks)
    const result = await llm.generateParsed(user, TagBatchSchema, { system })
    const expected = new Set(state.expectedIds)
    const segments = splitIntoSegments(state.narratedText)
    const tagByPanel = new Map<number, ResolvedTag>()
    // A hallucinated/misremembered id is dropped BEFORE ranges are fixed up, so its segments go to a real panel.
    const known = result.chunks.filter((c) => expected.has(c.panel_id))
    for (const c of coverAllSegments(clampToDisjointRanges(known), segments.length)) {
      // The words are always the source's; tag only chose the range.
      tagByPanel.set(c.panel_id, { ...c, narration: joinSegments(segments, Number(c.from), Number(c.to)) })
    }
    // The one log line that actually shows PLACEMENT — narrate's log only
    // shows the unattributed prose, this shows what tag decided belongs to
    // which panel, in panel order, which is what makes a bad split visible.
    const attributed = [...tagByPanel.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([panelId, tag]) => `  <${panelId}> ${tag.narration || '(unassigned)'}`)
      .join('\n')
    logger.log(`[Narration Stage] tag attribution:\n${attributed}`)
    return { tagByPanel }
  } catch (err) {
    if (isCancelled(err)) throw err
    const message = err instanceof Error ? err.message : String(err)
    logger.warn(`[Narration Stage] Tag/attribution pass failed — batch lost, not just tags: ${message}`)
    return { tagByPanel: new Map() }
  }
}

function postprocessNode(state: NarrationGraphStateT): Partial<NarrationGraphStateT> {
  const finalChunks: NarrativeChunk[] = []
  for (const [panelId, tag] of state.tagByPanel) {
    const rawText = tag.narration ?? ''
    if (!rawText.trim()) continue // tag assigned nothing to this panel — skipped, no row at all

    const emotion = tag.emotion ?? 'neutral'
    const intensity = rescaleIntensity(tag.intensity ?? 0)

    const narr = cleanNarrationText(rawText)
    if (!narr.trim()) continue // was markup-only

    const pacing = applyChunkPacing(emotion, intensity, narr)

    finalChunks.push({
      panelId,
      narration: narr,
      emotion,
      intensity,
      voiceSpeed: pacing.voiceSpeed,
      voiceTension: pacing.voiceTension,
      voicePause: pacing.voicePause,
      openHook: tag.open_hook || null,
      resolvedHook: tag.resolved_hook || null,
    })
  }
  return { finalChunks }
}

export interface NarrationGraphResult {
  chunks: NarrativeChunk[]
}

export interface NarrationGraphOptions {
  /** Defaults to `console` — pass the real `~/core/logger` from the app so output survives to main.log. */
  logger?: NarrationLogger
}

/** What `narrate` needs: just the prompt built for this batch. */
export interface NarrateInput {
  prompt: string
  system?: string
}

/** What `tag` needs: narrate's prose plus the facts to align it against. */
export interface TagInput {
  narratedText: string
  expectedIds: number[]
  openHooks: string[]
  panelFacts: NarrationPanelFacts[]
}

/**
 * Built once per narration stage run (llm/signal are stage-scoped),
 * invoked once per batch with that batch's prompt + panel facts.
 */
export function createNarrationGraph(
  llms: { narrate: NarrationLLM; tag: NarrationLLM },
  signal: AbortSignal,
  options: NarrationGraphOptions,
) {
  const logger = options.logger ?? console

  const narrateGraph = new StateGraph(NarrationGraphState)
    .addNode('narrate', (state) => narrateNode(state, llms.narrate, signal, logger))
    .addEdge(START, 'narrate')
    .addEdge('narrate', END)
    .compile()

  const tagGraph = new StateGraph(NarrationGraphState)
    .addNode('tag', (state) => tagNode(state, llms.tag, signal, logger))
    .addNode('postprocess', postprocessNode)
    .addEdge(START, 'tag')
    .addEdge('tag', 'postprocess')
    .addEdge('postprocess', END)
    .compile()

  return {
    /** Phase 1. Await this before building the next batch's prompt. */
    async narrate(input: NarrateInput): Promise<string> {
      const result = await narrateGraph.invoke(input)
      return result.narratedText
    },
    /** Phase 2. Safe to leave in flight while phase 1 runs for the next batch. */
    async tag(input: TagInput): Promise<NarrationGraphResult> {
      const result = await tagGraph.invoke(input)
      return { chunks: result.finalChunks }
    },
  }
}

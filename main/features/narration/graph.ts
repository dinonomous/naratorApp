import { Annotation, END, START, StateGraph } from '@langchain/langgraph'
import type { InteropZodType } from '@langchain/core/utils/types'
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
 * castVerify (node 3) is DISABLED — see the comment on castVerifyNode.
 *
 * The two phases take SEPARATE llms. narrate returns plain prose, so it is free
 * to run on a model chosen for how it writes; tag has to hold a JSON schema.
 *
 * llms/castVerify/logger are injected, never imported: config.ts touches
 * electron at module load, which the plain-node graph.check.ts cannot survive.
 */

interface NarrationLLM {
  generate(prompt: string): Promise<string>
  generateParsed<T extends Record<string, unknown>>(prompt: string, schema: InteropZodType<T>): Promise<T>
}

/**
 * Matches `~/core/logger`. Defaults to `console` for checks; the app must pass
 * the real logger or nothing reaches userData/logs/main.log.
 */
interface NarrationLogger {
  log(message: string): void
  warn(message: string): void
}

/** Structural match for `main/features/cast/castVerify.ts`'s `verifyAndEnrollBatchFaces`. */
interface CastVerifyFn {
  (input: {
    seriesSlug: string
    panelIds: number[]
    narrationText: string
    knownNames: string[]
    signal?: AbortSignal
  }): Promise<{ enrolledNames: string[]; anyChange: boolean }>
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
  /** Panel ids (panelIndex, matches vision's panel_id) expected in this batch. */
  expectedIds: Annotation<number[]>,
  /** Panel DB ids (panels.id) for the same batch — what panelFacesRepo/castVerify need. */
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
  if (signal.aborted) throw new Error('cancelled')
  // llm.generate() already retries transport failures internally
  // (LLMService.callWithRetry) — no second retry loop here. A failure that
  // survives that still shouldn't lose the chapter, so it degrades to an
  // empty batch (same as tag/castVerify below) instead of throwing.
  try {
    logger.log('[Narration Stage] LLM generation...')
    const text = await llm.generate(state.prompt)
    logger.log(`[Narration Stage] narrate output:\n${text}`)
    return { narratedText: text }
  } catch (err) {
    if (err instanceof Error && err.message === 'cancelled') throw err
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
  if (signal.aborted) throw new Error('cancelled')

  try {
    const prompt = buildTagPrompt(state.narratedText, state.panelFacts, state.openHooks)
    const result = await llm.generateParsed(prompt, TagBatchSchema)
    const expected = new Set(state.expectedIds)
    const segments = splitIntoSegments(state.narratedText)
    const tagByPanel = new Map<number, ResolvedTag>()
    for (const c of result.chunks) {
      if (!expected.has(c.panel_id)) continue // hallucinated/misremembered id — drop, don't invent a panel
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
    if (err instanceof Error && err.message === 'cancelled') throw err
    const message = err instanceof Error ? err.message : String(err)
    logger.warn(`[Narration Stage] Tag/attribution pass failed — batch lost, not just tags: ${message}`)
    return { tagByPanel: new Map() }
  }
}

/**
 * DISABLED — not wired into either graph.
 *
 * It re-sent every panel's facts plus the full tagged narration to name faces
 * that castId had already had a go at, and its `anyChange` result triggered a
 * whole-chapter castId re-run mid-batch — which is what made the progress bar
 * jump backwards (castIdStage drives the same ctx.onProgress from 0 again).
 *
 * Kept, not deleted: if it comes back it should take only the narration text
 * and the unnamed face ids, not the panel facts — the narration already names
 * whoever it introduced, so the panel facts are redundant input.
 */
async function castVerifyNode(
  state: NarrationGraphStateT,
  castVerify: CastVerifyFn,
  signal: AbortSignal,
  logger: NarrationLogger,
): Promise<Partial<NarrationGraphStateT>> {
  const narrationText = [...state.tagByPanel.values()]
    .map((t) => t.narration ?? '')
    .filter((t) => t.trim())
    .join(' ')
  if (state.panelDbIds.length === 0 || !narrationText) {
    return { castResult: { enrolledNames: [], anyChange: false } }
  }
  if (signal.aborted) throw new Error('cancelled')

  try {
    const castResult = await castVerify({
      seriesSlug: state.seriesSlug,
      panelIds: state.panelDbIds,
      narrationText,
      knownNames: state.knownNames,
      signal,
    })
    return { castResult }
  } catch (err) {
    if (err instanceof Error && err.message === 'cancelled') throw err
    const message = err instanceof Error ? err.message : String(err)
    logger.warn(`[Narration Stage] castVerify failed for this batch (skipping): ${message}`)
    return { castResult: { enrolledNames: [], anyChange: false } }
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
}

/** What `tag` needs: narrate's prose plus the facts to align it against. */
export interface TagInput {
  narratedText: string
  expectedIds: number[]
  openHooks: string[]
  panelFacts: NarrationPanelFacts[]
}

/**
 * Built once per narration stage run (llm/castVerify/signal are stage-scoped),
 * invoked once per batch with that batch's prompt + panel facts.
 */
export function createNarrationGraph(
  llms: { narrate: NarrationLLM; tag: NarrationLLM },
  castVerify: CastVerifyFn,
  signal: AbortSignal,
  options: NarrationGraphOptions,
) {
  const logger = options.logger ?? console
  // castVerify is disabled (see castVerifyNode). The parameter stays so
  // re-enabling is a wiring change here, not a signature change at every caller.
  void castVerify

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

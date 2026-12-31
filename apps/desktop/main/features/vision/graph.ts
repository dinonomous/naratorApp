import { Annotation, END, Send, START, StateGraph } from '@langchain/langgraph'
import { isCancelled } from '../../shared/cancel'
import type { VisionPanelFacts } from '../narration/prompts/continuity'
import type { BatchInfoItem, TextLine } from './panelVision'

/**
 * A chapter's vision batches, run concurrently:
 *
 *   START ─Send per batch─▶ analyze ×N ─▶ retryFailed ─▶ finalize ─▶ END
 *
 * Batches are independent and carry no panel from another batch. Names come
 * from castId's face tags, which exist for every panel before this stage starts.
 *
 * One throwing Send task fails the whole superstep, so `analyze` never throws
 * except for `cancelled`, which is meant to stop everything. A failed batch is
 * held, not written: `retryFailed` re-runs it once, one at a time, after the
 * burst that probably caused it is over, and only `finalize` writes
 * placeholders for what is still failed.
 *
 * Deps are injected (config.ts touches electron at load), so
 * tools/checks/visionGraph.check.ts runs this under plain node.
 */

export interface VisionFacts extends VisionPanelFacts {
  panelDbId: number
}

/** `jpeg` is the tagged panel image, kept only in sheet mode (features/vision/sheet.ts composites it). */
export type EncodedPanel = BatchInfoItem & { panelDbId: number; jpeg?: Buffer }

export interface PanelRef {
  id: number
  panelIndex: number
}

export interface BatchPlan {
  batchNo: number
  panels: PanelRef[]
  /** OCR-read text-only panels in this batch's span, shown to the model as text only (no image, no entry back). */
  texts: TextLine[]
}

interface PendingBatch {
  batchNo: number
  items: EncodedPanel[]
  texts: TextLine[]
  error: string
}

interface BatchOutcome {
  /** Placeholders already written for this batch (crop failures, omitted panels). */
  failedPanels: number
  /** Whole-batch failure awaiting the tail retry. */
  pending: PendingBatch | null
}

export interface VisionGraphDeps<P extends PanelRef> {
  encode(panel: P): Promise<EncodedPanel | null>
  /** One vision call. Throws when the whole batch fails; omitted panels come back as placeholders. */
  analyze(items: EncodedPanel[], isChapterOpen: boolean, texts: TextLine[]): Promise<VisionFacts[]>
  persist(facts: VisionFacts[]): void
  onBatchDone(panelCount: number): void
  onRetry(batchCount: number): void
  logger: { log(message: string): void; warn(message: string): void }
  concurrency: number
  signal: AbortSignal
}

export function placeholderFacts(panelDbId: number, panelIndex: number, reason: string): VisionFacts {
  return {
    panelDbId,
    panelId: panelIndex,
    scene: '[Analysis Failed]',
    continuity: '',
    environment: '',
    characterDialogue: '',
    isMeaningful: false,
    extractionFailed: true,
    skipReason: reason,
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isRateLimit(message: string): boolean {
  return message.includes('429') || message.includes('RESOURCE_EXHAUSTED')
}

const VisionGraphState = Annotation.Root({
  batches: Annotation<BatchPlan[]>,
  /** The one batch a Send task works on. */
  batch: Annotation<BatchPlan>,
  outcomes: Annotation<BatchOutcome[]>({ reducer: (a, b) => a.concat(b), default: () => [] }),
  stillFailed: Annotation<PendingBatch[]>,
  retriedFailedPanels: Annotation<number>,
  failedPanels: Annotation<number>,
})

type State = typeof VisionGraphState.State

export function createVisionGraph<P extends PanelRef>(deps: VisionGraphDeps<P>) {
  const { logger, signal } = deps

  function checkCancelled(): void {
    signal.throwIfAborted()
  }

  /** Writes the facts on success and returns how many are placeholders; null on whole-batch failure. */
  async function tryAnalyze(items: EncodedPanel[], texts: TextLine[]): Promise<{ failedPanels: number } | { error: string }> {
    try {
      const facts = await deps.analyze(items, items[0].panelId === 1, texts)
      deps.persist(facts)
      return { failedPanels: facts.filter((f) => f.extractionFailed).length }
    } catch (err) {
      if (isCancelled(err)) throw err
      return { error: errorMessage(err) }
    }
  }

  async function analyzeNode(state: State): Promise<Partial<State>> {
    checkCancelled()
    const plan = state.batch
    const items: EncodedPanel[] = []
    const cropFailed: VisionFacts[] = []
    for (const panel of plan.panels) {
      const encoded = await deps.encode(panel as P)
      if (encoded) {
        items.push(encoded)
      } else {
        logger.warn(`[Vision Stage] Could not crop panel #${panel.panelIndex} from the raw image`)
        cropFailed.push(placeholderFacts(panel.id, panel.panelIndex, 'Image file not found'))
      }
    }
    if (cropFailed.length > 0) deps.persist(cropFailed)
    items.sort((a, b) => a.panelId - b.panelId)

    let outcome: BatchOutcome = { failedPanels: cropFailed.length, pending: null }
    if (items.length > 0) {
      logger.log(`[Vision Stage] Batch ${plan.batchNo}: panels ${items[0].panelId}-${items[items.length - 1].panelId}`)
      const result = await tryAnalyze(items, plan.texts)
      if ('error' in result) {
        logger.warn(`[Vision Stage] Batch ${plan.batchNo} failed, held for the tail retry: ${result.error}`)
        outcome = { ...outcome, pending: { batchNo: plan.batchNo, items, texts: plan.texts, error: result.error } }
      } else {
        outcome = { ...outcome, failedPanels: outcome.failedPanels + result.failedPanels }
      }
    }
    deps.onBatchDone(plan.panels.length)
    return { outcomes: [outcome] }
  }

  async function retryFailedNode(state: State): Promise<Partial<State>> {
    const pending = state.outcomes.flatMap((o) => (o.pending ? [o.pending] : [])).sort((a, b) => a.batchNo - b.batchNo)
    if (pending.length === 0) return { stillFailed: [], retriedFailedPanels: 0 }

    deps.onRetry(pending.length)
    const stillFailed: PendingBatch[] = []
    let retriedFailedPanels = 0
    let quotaGone = false
    for (const batch of pending) {
      checkCancelled()
      if (quotaGone) {
        stillFailed.push(batch)
        continue
      }
      logger.log(`[Vision Stage] Tail retry of batch ${batch.batchNo}`)
      const result = await tryAnalyze(batch.items, batch.texts)
      if ('error' in result) {
        stillFailed.push({ ...batch, error: result.error })
        // Still rate limited after the cooldown: the quota is gone, not bursting.
        if (isRateLimit(result.error)) quotaGone = true
      } else {
        retriedFailedPanels += result.failedPanels
      }
    }
    return { stillFailed, retriedFailedPanels }
  }

  function finalizeNode(state: State): Partial<State> {
    let failedPanels = state.retriedFailedPanels
    for (const o of state.outcomes) failedPanels += o.failedPanels
    for (const batch of state.stillFailed) {
      logger.warn(`[Vision Stage] Batch ${batch.batchNo} failed after the tail retry: ${batch.error}`)
      deps.persist(batch.items.map((i) => placeholderFacts(i.panelDbId, i.panelId, batch.error)))
      failedPanels += batch.items.length
    }
    return { failedPanels }
  }

  const graph = new StateGraph(VisionGraphState)
    .addNode('analyze', analyzeNode)
    .addNode('retryFailed', retryFailedNode)
    .addNode('finalize', finalizeNode)
    .addConditionalEdges(START, (s) => s.batches.map((batch) => new Send('analyze', { batch })), ['analyze'])
    .addEdge('analyze', 'retryFailed')
    .addEdge('retryFailed', 'finalize')
    .addEdge('finalize', END)
    .compile()

  return {
    /** Runs every batch; resolves with how many panels ended as placeholders. */
    async run(batches: BatchPlan[]): Promise<{ failedPanels: number }> {
      // No retryPolicy: LLMService already retries, and stacking them multiplies cost.
      // LangGraph 1.4.12: maxConcurrency 1 runs the FIRST Send task only and ends the graph with no result (ch22 vision,
      // 2026-10-28: 1 of 13 batches ran, "undefined/88 failed"). So never 1; an MCP harness is already served the oldest
      // request first by agentQueue. tools/checks/visionGraph.check.ts pins this.
      const result = await graph.invoke({ batches }, { maxConcurrency: Math.max(2, deps.concurrency), signal })
      return { failedPanels: result.failedPanels }
    },
  }
}

/**
 * Batches of `size` (or the supplied `groups` sizes for sheet density), with no image carried between batches.
 * A text-only panel goes to every batch whose span holds it: from the previous batch's last panel to the NEXT
 * batch's first image panel, so a line between two batches is the first one's trailing line and the next one's
 * lead-in. Batch 1 starts at the chapter's start and the last batch runs to its end.
 */
export function planBatches<P extends PanelRef>(panels: P[], size: number, texts: TextLine[] = [], groups?: number[]): BatchPlan[] {
  const chunks: P[][] = []
  if (groups) {
    let offset = 0
    for (const count of groups) {
      if (offset >= panels.length) break
      const take = Math.max(1, Math.floor(count))
      chunks.push(panels.slice(offset, offset + take))
      offset += take
    }
    if (offset < panels.length) chunks.push(panels.slice(offset))
  } else {
    for (let i = 0; i < panels.length; i += size) chunks.push(panels.slice(i, i + size))
  }
  return chunks.map((chunk, k) => {
    const from = k > 0 ? chunks[k - 1][chunks[k - 1].length - 1].panelIndex : -Infinity
    const to = k + 1 < chunks.length ? chunks[k + 1][0].panelIndex : Infinity
    return {
      batchNo: k + 1,
      panels: chunk,
      texts: texts.filter((t) => t.panelId > from && t.panelId < to).sort((a, b) => a.panelId - b.panelId),
    }
  })
}

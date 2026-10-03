/**
 * The vision fan-out, with stubbed deps: no API quota, no Electron, no DB.
 *
 * What it pins: the concurrency cap holds and is actually used, out-of-order
 * completion loses nothing, each batch's CONTEXT is the previous batch's last
 * panel, a failed batch is retried once AFTER the fan-out and leaves no
 * placeholder when that works, a retry that is still rate-limited ends the tail
 * pass, and a cancel writes nothing.
 */
import assert from 'node:assert/strict'
import { CancelledError } from '../../main/shared/cancel'
import {
  createVisionGraph,
  placeholderFacts,
  planBatches,
  type EncodedPanel,
  type PanelRef,
  type VisionFacts,
  type VisionGraphDeps,
} from '../../main/features/vision/graph'

const panels: PanelRef[] = Array.from({ length: 20 }, (_, i) => ({ id: 100 + i + 1, panelIndex: i + 1 }))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// planBatches: 20 panels at 6 -> 6/6/6/2, context = previous batch's last panel.
const plans = planBatches(panels, 6)
assert.deepEqual(
  plans.map((b) => b.panels.map((p) => p.panelIndex)),
  [
    [1, 2, 3, 4, 5, 6],
    [7, 8, 9, 10, 11, 12],
    [13, 14, 15, 16, 17, 18],
    [19, 20],
  ],
)
assert.deepEqual(
  plans.map((b) => b.context?.panelIndex ?? null),
  [null, 6, 12, 18],
  'batch k gets batch k-1 last panel; the chapter opening gets none',
)

interface Call {
  batchStart: number
  context: number | null
  isChapterOpen: boolean
  phase: 'fanout' | 'tail'
}

function harness(opts: {
  concurrency?: number
  /** Return an Error to fail the call, or undefined to succeed. */
  failWith?: (batchStart: number, attempt: number) => Error | undefined
  cropFails?: Set<number>
  signal?: AbortSignal
}) {
  const persisted: VisionFacts[] = []
  const calls: Call[] = []
  const attempts = new Map<number, number>()
  let inFlight = 0
  let maxInFlight = 0
  let fanoutDone = 0
  const encode = async (p: PanelRef): Promise<EncodedPanel | null> =>
    opts.cropFails?.has(p.panelIndex)
      ? null
      : { panelDbId: p.id, panelId: p.panelIndex, sentWidth: 1, sentHeight: 1, dataUrl: `img${p.panelIndex}` }

  const deps: VisionGraphDeps<PanelRef> = {
    encode,
    analyze: async (items, context, isChapterOpen) => {
      const batchStart = items[0].panelId
      const attempt = (attempts.get(batchStart) ?? 0) + 1
      attempts.set(batchStart, attempt)
      calls.push({ batchStart, context: context?.panelId ?? null, isChapterOpen, phase: fanoutDone >= plans.length ? 'tail' : 'fanout' })
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await sleep(5 + Math.random() * 25) // random order of completion
      inFlight--
      const err = opts.failWith?.(batchStart, attempt)
      if (err) throw err
      return items.map((i) => ({ ...placeholderFacts(i.panelDbId, i.panelId, ''), scene: `seen ${i.panelId}`, extractionFailed: false }))
    },
    persist: (facts) => persisted.push(...facts),
    onBatchDone: () => fanoutDone++,
    onRetry: () => {},
    logger: { log: () => {}, warn: () => {} },
    concurrency: opts.concurrency ?? 2,
    signal: opts.signal ?? new AbortController().signal,
  }
  return { graph: createVisionGraph(deps), persisted, calls, stats: () => ({ maxInFlight }) }
}

async function main() {
  // 1. Happy path: cap held AND used; every panel written once; context + opening flags right.
  {
    const h = harness({ concurrency: 2 })
    const { failedPanels } = await h.graph.run(plans)
    assert.equal(failedPanels, 0)
    assert.equal(h.stats().maxInFlight, 2, 'never above the cap, and the cap is actually reached')
    assert.deepEqual(
      h.persisted.map((f) => f.panelId).sort((a, b) => a - b),
      panels.map((p) => p.panelIndex),
    )
    const byStart = new Map(h.calls.map((c) => [c.batchStart, c]))
    assert.deepEqual(
      [1, 7, 13, 19].map((s) => byStart.get(s)?.context ?? null),
      [null, 6, 12, 18],
    )
    assert.deepEqual(
      [1, 7, 13, 19].map((s) => byStart.get(s)?.isChapterOpen),
      [true, false, false, false],
    )
  }

  // 2. A burst failure on one batch: retried once after the fan-out, no placeholder left behind.
  {
    const h = harness({ failWith: (s, attempt) => (s === 7 && attempt === 1 ? new Error('429 Too Many Requests') : undefined) })
    const { failedPanels } = await h.graph.run(plans)
    assert.equal(failedPanels, 0)
    const retry = h.calls.filter((c) => c.batchStart === 7)
    assert.deepEqual(
      retry.map((c) => c.phase),
      ['fanout', 'tail'],
      'one fan-out attempt, one tail retry, in that order',
    )
    assert.equal(retry[1].context, 6, 'the retry keeps its context panel')
    assert.ok(!h.persisted.some((f) => f.extractionFailed), 'a retry that worked leaves no placeholder rows')
    assert.equal(h.persisted.length, 20)
  }

  // 3. Still rate-limited on the tail: stop there, placeholder both failed batches, don't burn more calls.
  {
    const h = harness({ failWith: (s) => (s === 7 || s === 13 ? new Error('429 RESOURCE_EXHAUSTED') : undefined) })
    const { failedPanels } = await h.graph.run(plans)
    assert.equal(failedPanels, 12)
    const tail = h.calls.filter((c) => c.phase === 'tail').map((c) => c.batchStart)
    assert.deepEqual(tail, [7], 'batch 13 is not retried once batch 7 comes back rate-limited')
    const placeholders = h.persisted
      .filter((f) => f.extractionFailed)
      .map((f) => f.panelId)
      .sort((a, b) => a - b)
    assert.deepEqual(placeholders, [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
  }

  // 4. A non-rate-limit failure does not end the tail pass.
  {
    const h = harness({ failWith: (s) => (s === 7 || s === 13 ? new Error('socket hang up') : undefined) })
    await h.graph.run(plans)
    assert.deepEqual(
      h.calls.filter((c) => c.phase === 'tail').map((c) => c.batchStart),
      [7, 13],
    )
  }

  // 5. Crop failures: placeholder written, counted, rest of the batch still analysed.
  //    A context panel that can't be cropped just means no context.
  {
    const h = harness({ cropFails: new Set([3, 12]) })
    const { failedPanels } = await h.graph.run(plans)
    assert.equal(failedPanels, 2)
    assert.equal(h.calls.find((c) => c.batchStart === 13)?.context, null, 'panel 12 failed to crop -> batch 3 has no context')
    assert.equal(h.persisted.length, 20)
  }

  // 6. Cancel: the run rejects and not one placeholder is written.
  {
    const controller = new AbortController()
    const h = harness({
      signal: controller.signal,
      failWith: (s) => {
        if (s === 7) {
          controller.abort(new CancelledError())
          return new CancelledError()
        }
        return undefined
      },
    })
    await assert.rejects(h.graph.run(plans))
    assert.ok(!h.persisted.some((f) => f.extractionFailed), 'a cancelled batch must not turn into placeholder rows')
  }

  console.log('visionGraph.check.ts: all assertions passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

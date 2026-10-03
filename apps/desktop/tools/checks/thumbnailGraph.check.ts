/**
 * Wiring check for the thumbnail graph (main/features/thumbnail/graph.ts).
 * Stubbed models and loaders — no API quota, no Electron, no DB.
 *
 * What is pinned is the routing, because a routing bug fails SILENTLY — the
 * image still generates, it is just built from the wrong chapters, or the
 * range quietly costs a 600k-token request:
 *  - a big range is shortlisted on summaries until at most `detailChapters`
 *    remain, and only those reach the panel digest;
 *  - a small range never pays for a shortlist call;
 *  - a model that answers junk still shrinks the pool, so the loop ends;
 *  - chapters with no stored summary never enter the funnel;
 *  - the creator's direction reaches every prompt that decides anything;
 *  - every step brackets itself with start/done on the progress stream the
 *    UI draws, and says something BEFORE the slow image call.
 */
import assert from 'node:assert/strict'
import { CancelledError, isCancelled } from '../../main/shared/cancel'
import {
  createThumbnailGraph,
  routeCandidates,
  type SpanChapter,
  type ThumbnailDeps,
  type WriterContentPart,
} from '../../main/features/thumbnail/graph'
import type { DigestInput } from '../../main/features/thumbnail/prompts'
import type { ThumbnailProgress } from '../../main/features/thumbnail/steps'

const opts = { detailChapters: 10, shortlistWindow: 25, refPanels: 3, sendReferences: true }
const quiet = { info: () => {}, warn: () => {} }

const span = (from: number, to: number): SpanChapter[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ id: 1000 + from + i, chapterNumber: from + i }))

/** Chapter numbers listed in a shortlist prompt, in order. */
const listed = (prompt: string) => [...prompt.matchAll(/^Chapter (\d+):/gm)].map((m) => Number(m[1]))

interface Trace {
  steps: string[]
  shortlistPrompts: string[]
  digestChapters: number[]
  hookPrompt: string
  writerText: string
  renderRefs: string[] | undefined
  progress: ThumbnailProgress[]
}

function stubDeps(options: {
  summarised?: (chapterNumber: number) => boolean
  /** What a shortlist call answers, given the chapter numbers it was shown. */
  shortlist?: (shown: number[], prompt: string) => unknown
  renderFails?: boolean
  signal?: AbortSignal
}): { deps: ThumbnailDeps; trace: Trace } {
  const trace: Trace = {
    steps: [],
    shortlistPrompts: [],
    digestChapters: [],
    hookPrompt: '',
    writerText: '',
    renderRefs: undefined,
    progress: [],
  }
  const summarised = options.summarised ?? (() => true)
  const shortlist = options.shortlist ?? ((shown: number[]) => ({ picks: shown.slice(0, 3).map((chapter) => ({ chapter, moment: 'm' })) }))

  const deps: ThumbnailDeps = {
    picker: {
      model: 'stub',
      generateParsed: async <T extends Record<string, unknown>>(prompt: string) => {
        if (prompt.includes('--- CHAPTER SUMMARIES ---')) {
          trace.steps.push('shortlist')
          trace.shortlistPrompts.push(prompt)
          return shortlist(listed(prompt), prompt) as T
        }
        trace.steps.push('pickHook')
        trace.hookPrompt = prompt
        return { hook: 'She is shot.', beats: ['her', 'the gun'], panelRefs: ['40:2'], title_text: 'SHOT' } as unknown as T
      },
    },
    writer: {
      generateWithContent: async (parts: WriterContentPart[]) => {
        trace.steps.push('writePrompt')
        trace.writerText = parts.map((p) => (p.type === 'text' ? p.text : '[img]')).join('\n')
        return '```\nA painted key visual.\n```'
      },
    },
    loadSummaries: (chapters) =>
      chapters
        .filter((c) => summarised(c.chapterNumber))
        .map((c) => ({ chapterNumber: c.chapterNumber, text: `summary ${c.chapterNumber}` })),
    loadDigestInput: (chapters): DigestInput => {
      trace.steps.push('digest')
      trace.digestChapters = chapters.map((c) => c.chapterNumber)
      return {
        seriesSlug: 'demo',
        series: undefined,
        characters: [],
        panels: chapters.map((c) => ({
          chapterNumber: c.chapterNumber,
          panelIndex: 2,
          scene: 's',
          environment: '',
          narration: 'n',
          emotion: '',
        })),
        panelsPerChapter: 30,
      }
    },
    loadRefImages: async (refs) => {
      trace.steps.push('gatherRefs')
      return { panelIds: refs.map((_, i) => i + 1), dataUrls: refs.map(() => 'data:image/png;base64,AA') }
    },
    renderImage: async (_prompt, references) => {
      trace.steps.push('render')
      trace.renderRefs = references
      if (options.renderFails) throw new Error('image provider 502')
      return Buffer.from('png')
    },
    imageModel: 'stub-painter',
    logger: quiet,
    onProgress: (p) => trace.progress.push(p),
    signal: options.signal,
  }
  return { deps, trace }
}

async function main() {
  // --- routing rule ----------------------------------------------------------
  const cands = (n: number) => span(1, n).map((chapter) => ({ chapter, summary: '' }))
  assert.equal(routeCandidates(cands(10), 10), 'digest', 'exactly detailChapters must NOT shortlist')
  assert.equal(routeCandidates(cands(11), 10), 'shortlist')

  // --- a small range: today's path, no shortlist call ------------------------
  {
    const { deps, trace } = stubDeps({})
    const out = await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 8), titleText: '', userPrompt: '' })
    assert.deepEqual(trace.steps, ['digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render'])
    assert.deepEqual(trace.digestChapters, [1, 2, 3, 4, 5, 6, 7, 8], 'a small range must read every chapter')
    assert.equal(out.prompt, 'A painted key visual.', 'code fences not stripped')
    assert.equal(out.hook, 'She is shot.')
    assert.deepEqual(out.refPanelIds, [1])
    assert.equal(trace.renderRefs?.length, 1, 'sendReferences=true must pass the crops on')
    assert.ok(trace.writerText.includes('"SHOT"'), "empty titleText falls back to the pick's title_text")
    assert.ok(!trace.hookPrompt.includes("CREATOR'S DIRECTION"), 'no direction must add nothing')

    // The progress stream the UI draws: every step bracketed start → done, in order.
    const brackets = trace.progress.filter((p) => p.kind !== 'note').map((p) => `${p.kind}:${p.step}`)
    assert.deepEqual(brackets, [
      'start:scope',
      'done:scope',
      'start:digest',
      'done:digest',
      'start:pickHook',
      'done:pickHook',
      'start:gatherRefs',
      'done:gatherRefs',
      'start:writePrompt',
      'done:writePrompt',
      'start:render',
      'done:render',
    ])
    const notes = (step: string) => trace.progress.filter((p) => p.kind === 'note' && p.step === step)
    assert.ok(
      notes('pickHook').some((p) => p.headline && p.text === 'Chose: She is shot.'),
      'the chosen hook must be the headline',
    )
    // The image call is the slow one (~2 min): it must announce itself first,
    // naming the model, or the run looks hung exactly where it is busiest.
    const painting = notes('render')[0]
    assert.ok(painting && painting.text.includes('stub-painter') && !painting.headline)
    assert.ok(notes('render').some((p) => p.headline && p.text === 'Image ready'))
    for (const step of ['scope', 'digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render'])
      assert.ok(
        notes(step).some((p) => p.headline),
        `${step} reported no headline for the done state`,
      )
  }

  // --- a failure is reported on the step that broke ---------------------------
  {
    const { deps, trace } = stubDeps({ renderFails: true })
    await assert.rejects(
      createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 3), titleText: '', userPrompt: '' }),
      /502/,
    )
    const last = trace.progress[trace.progress.length - 1]
    assert.deepEqual([last.kind, last.step, last.text], ['failed', 'render', 'image provider 502'])
  }

  // --- 200 chapters: funnel down to ≤10, then the normal path ----------------
  {
    const wish = 'use the betrayal in chapter 40'
    const { deps, trace } = stubDeps({})
    await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 200), titleText: 'T', userPrompt: wish })

    // Round 1: 8 windows of 25 → 3 each = 24. Round 2: one window → keep 10.
    assert.equal(trace.shortlistPrompts.length, 9, `expected 8 + 1 shortlist calls, got ${trace.shortlistPrompts.length}`)
    assert.ok(
      trace.shortlistPrompts.slice(0, 8).every((p) => listed(p).length === 25),
      'round 1 windows must be 25 wide',
    )
    assert.equal(listed(trace.shortlistPrompts[8]).length, 24)
    assert.ok(trace.shortlistPrompts[8].includes('up to 10 entries'), 'the last round keeps detailChapters')
    assert.ok(trace.digestChapters.length <= 10 && trace.digestChapters.length > 0, `digest got ${trace.digestChapters.length} chapters`)
    assert.deepEqual(
      trace.digestChapters,
      [...trace.digestChapters].sort((a, b) => a - b),
      'digest chapters out of story order',
    )
    assert.deepEqual(trace.steps.slice(-5), ['digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render'])

    // The direction reaches every call that decides anything.
    assert.ok(
      trace.shortlistPrompts.every((p) => p.includes(wish)),
      'direction missing from a shortlist window',
    )
    assert.ok(trace.hookPrompt.includes(wish), 'direction missing from the hook pick')
    assert.ok(trace.writerText.includes(wish), 'direction missing from the prompt writer')
    // shortlist starts once per round; the UI keeps one row for it.
    assert.equal(trace.progress.filter((p) => p.kind === 'start' && p.step === 'shortlist').length, 2)
  }

  // --- junk answers still shrink the pool, so the loop ends -------------------
  {
    const { deps, trace } = stubDeps({ shortlist: () => ({ picks: [{ chapter: 99999 }, { chapter: -1 }] }) })
    await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 60), titleText: '', userPrompt: '' })
    // 60 → 3 windows, each falls back to its middle chapter → 3 ≤ 10.
    assert.equal(trace.shortlistPrompts.length, 3)
    assert.equal(trace.digestChapters.length, 3)
  }

  // --- a mis-set window that can't shrink is cut rather than looping ----------
  {
    const { deps, trace } = stubDeps({})
    await createThumbnailGraph(deps, { ...opts, shortlistWindow: 2 }).run({
      seriesSlug: 'demo',
      chapters: span(1, 30),
      titleText: '',
      userPrompt: '',
    })
    assert.ok(trace.digestChapters.length <= 10)
  }

  // --- chapters without a summary never enter the funnel ---------------------
  {
    const { deps, trace } = stubDeps({ summarised: (n) => n % 2 === 0 })
    await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 50), titleText: '', userPrompt: '' })
    const shown = trace.shortlistPrompts.flatMap(listed)
    assert.ok(shown.length > 0 && shown.every((n) => n % 2 === 0), 'an unsummarised chapter reached the shortlist')
  }

  // --- a big range with NO summaries samples instead of reading everything ----
  {
    const { deps, trace } = stubDeps({ summarised: () => false })
    await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 200), titleText: '', userPrompt: '' })
    assert.equal(trace.shortlistPrompts.length, 0)
    assert.equal(trace.digestChapters.length, 10)
    assert.equal(trace.digestChapters[0], 1)
    assert.equal(trace.digestChapters[9], 200, 'the spread must reach the end of the range')
  }

  // --- sendReferences=false keeps the crops away from the image model --------
  {
    const { deps, trace } = stubDeps({})
    await createThumbnailGraph(deps, { ...opts, sendReferences: false }).run({
      seriesSlug: 'demo',
      chapters: span(1, 3),
      titleText: '',
      userPrompt: '',
    })
    assert.equal(trace.renderRefs, undefined)
  }

  // --- cancellation ----------------------------------------------------------
  {
    const controller = new AbortController()
    controller.abort(new CancelledError())
    const { deps, trace } = stubDeps({ signal: controller.signal })
    await assert.rejects(
      createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 50), titleText: '', userPrompt: '' }),
      isCancelled,
    )
    assert.equal(trace.steps.length, 0, 'a cancelled run must make no calls')
  }

  await assert.rejects(
    createThumbnailGraph(stubDeps({}).deps, opts).run({ seriesSlug: 'demo', chapters: [], titleText: '', userPrompt: '' }),
    /No chapters/,
  )

  console.log('thumbnailGraph.check.ts OK')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

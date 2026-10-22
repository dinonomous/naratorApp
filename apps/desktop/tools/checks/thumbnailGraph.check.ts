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
 *    UI draws, and says something BEFORE the slow image call;
 *  - a review with a blocking issue repaints by EDITING the reviewed image, at
 *    most `fixRounds` times, and the run returns the best-scoring image;
 *  - a review call that fails keeps the image instead of failing the run.
 */
import assert from 'node:assert/strict'
import { CancelledError, isCancelled } from '../../main/shared/cancel'
import {
  bestAttempt,
  createThumbnailGraph,
  routeCandidates,
  type SpanChapter,
  type ThumbnailDeps,
  type WriterContentPart,
} from '../../main/features/thumbnail/graph'
import { buildReviewPrompt, type DigestInput, type Review } from '../../main/features/thumbnail/prompts'
import type { ThumbnailProgress } from '../../main/features/thumbnail/steps'

const opts = { detailChapters: 10, shortlistWindow: 25, refPanels: 3, sendReferences: true, fixRounds: 2 }

const pass: Review = { issues: [], score: 9 }
const twice = (score: number): Review => ({
  issues: [{ kind: 'duplicate_person', severity: 'blocking', where: 'right edge', fix: 'remove the second copy of her' }],
  score,
})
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
  /** Every image call: its prompt and references, in order. */
  renders: { prompt: string; refs: string[] | undefined }[]
  /** What each review was shown: its text and how many images. */
  reviews: { text: string; images: string[] }[]
  progress: ThumbnailProgress[]
}

function stubDeps(options: {
  summarised?: (chapterNumber: number) => boolean
  /** What a shortlist call answers, given the chapter numbers it was shown. */
  shortlist?: (shown: number[], prompt: string) => unknown
  renderFails?: boolean
  /** One answer per review call, in order; past the end the last repeats. A thrown Error fails that call. */
  reviews?: (Review | Error)[]
  signal?: AbortSignal
}): { deps: ThumbnailDeps; trace: Trace } {
  const trace: Trace = {
    steps: [],
    shortlistPrompts: [],
    digestChapters: [],
    hookPrompt: '',
    writerText: '',
    renderRefs: undefined,
    renders: [],
    reviews: [],
    progress: [],
  }
  const reviews = options.reviews ?? [pass]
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
    reviewer: {
      model: 'stub-eye',
      generateParsedWithContent: async <T extends Record<string, unknown>>(parts: WriterContentPart[]) => {
        trace.steps.push('review')
        trace.reviews.push({
          text: parts.map((p) => (p.type === 'text' ? p.text : '')).join(''),
          images: parts.flatMap((p) => (p.type === 'image_url' ? [p.image_url.url] : [])),
        })
        const answer = reviews[Math.min(trace.reviews.length - 1, reviews.length - 1)]
        if (answer instanceof Error) throw answer
        return answer as unknown as T
      },
    },
    renderImage: async (prompt, references) => {
      trace.steps.push(trace.renders.length === 0 ? 'render' : 'fix')
      trace.renderRefs = references
      trace.renders.push({ prompt, refs: references })
      if (options.renderFails) throw new Error('image provider 502')
      // Each image is distinguishable, so the check can tell which one the run returned.
      return Buffer.from(`png${trace.renders.length}`)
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
    assert.deepEqual(
      trace.steps,
      ['digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render', 'review'],
      'a passing image must not be repainted',
    )
    assert.deepEqual(trace.digestChapters, [1, 2, 3, 4, 5, 6, 7, 8], 'a small range must read every chapter')
    assert.equal(out.bytes.toString(), 'png1')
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
      'start:review',
      'done:review',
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
    assert.ok(notes('review').some((p) => p.headline && p.text === 'Passed (9/10)'))
    for (const step of ['scope', 'digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render', 'review'])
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
    assert.deepEqual(trace.steps.slice(-6), ['digest', 'pickHook', 'gatherRefs', 'writePrompt', 'render', 'review'])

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

  // --- review → fix: edits the REVIEWED image, then re-reviews ---------------
  {
    const { deps, trace } = stubDeps({ reviews: [twice(3), pass] })
    const out = await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 3), titleText: 'SHOT', userPrompt: '' })
    assert.deepEqual(trace.steps.slice(-4), ['render', 'review', 'fix', 'review'])
    const fix = trace.renders[1]
    assert.equal(
      fix.refs?.[0],
      `data:image/png;base64,${Buffer.from('png1').toString('base64')}`,
      'a fix must edit the image that was reviewed',
    )
    assert.equal(fix.refs?.length, 2, 'the reference panels ride along for identity')
    assert.ok(fix.prompt.includes('right edge: remove the second copy of her'), 'the fix must carry what the review found')
    assert.ok(fix.prompt.includes('FIRST attached image'))
    // The review sees the references first and the image last, with the title it must carry.
    const firstReview = trace.reviews[0]
    assert.equal(firstReview.images.length, 2)
    assert.ok(firstReview.images[1].startsWith('data:image/png;base64,'))
    assert.ok(firstReview.text.includes('"SHOT"') && firstReview.text.includes('She is shot.'))
    assert.equal(out.bytes.toString(), 'png2', 'the fixed image passed, so it is the one returned')
  }

  // --- the loop stops at fixRounds and keeps the best image, not the last ----
  {
    const { deps, trace } = stubDeps({ reviews: [twice(4), twice(5), twice(2)] })
    const out = await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 3), titleText: '', userPrompt: '' })
    assert.equal(trace.renders.length, 3, 'one render + fixRounds (2) repaints, no more')
    assert.equal(trace.reviews.length, 3)
    assert.equal(out.bytes.toString(), 'png2', 'repaint 1 scored highest and must be kept')
    const headline = trace.progress.filter((p) => p.step === 'review' && p.headline).pop()
    assert.ok(headline?.text.startsWith('Still has 1 problem after 2 fixes'), String(headline?.text))
    assert.ok(trace.reviews[0].text.includes('"SHOT"'), "an empty titleText is checked against the pick's own title")
  }

  // --- fixRounds 0: review only ---------------------------------------------
  {
    const { deps, trace } = stubDeps({ reviews: [twice(3)] })
    await createThumbnailGraph(deps, { ...opts, fixRounds: 0 }).run({
      seriesSlug: 'demo',
      chapters: span(1, 3),
      titleText: '',
      userPrompt: '',
    })
    assert.equal(trace.renders.length, 1)
  }

  // --- a review call that fails keeps the image ------------------------------
  {
    const { deps, trace } = stubDeps({ reviews: [new Error('vision 500')] })
    const out = await createThumbnailGraph(deps, opts).run({ seriesSlug: 'demo', chapters: span(1, 3), titleText: '', userPrompt: '' })
    assert.equal(out.bytes.toString(), 'png1')
    assert.equal(trace.renders.length, 1, 'an unchecked image must not be repainted blind')
    assert.ok(trace.progress.some((p) => p.step === 'review' && p.headline && p.text === 'Not checked'))
  }

  assert.ok(buildReviewPrompt('p', 'h', '', 0).includes('NO text'), 'no title anywhere means the image must carry no text')

  // --- a repaint nobody could check never beats a reviewed image -------------
  assert.equal(bestAttempt([{ review: twice(2) }, { review: null }]), 0)
  assert.equal(bestAttempt([{ review: twice(5) }, { review: twice(5) }]), 1, 'a tie goes to the later, more-fixed image')

  // --- sendReferences=false: a fix sends only the image being fixed ----------
  {
    const { deps, trace } = stubDeps({ reviews: [twice(3), pass] })
    await createThumbnailGraph(deps, { ...opts, sendReferences: false }).run({
      seriesSlug: 'demo',
      chapters: span(1, 3),
      titleText: '',
      userPrompt: '',
    })
    assert.equal(trace.renders[1].refs?.length, 1)
    assert.ok(!trace.renders[1].prompt.includes('reference panels'))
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

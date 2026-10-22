import { Annotation, END, START, StateGraph } from '@langchain/langgraph'
import type { InteropZodType } from '@langchain/core/utils/types'
import {
  buildDigest,
  buildHookPickPrompt,
  buildImagePromptInstructions,
  buildImageFixPrompt,
  buildReviewPrompt,
  buildShortlistPrompt,
  HookPickSchema,
  imagePromptWithDirection,
  ReviewSchema,
  ShortlistSchema,
  spread,
  windows,
  type ChapterSummaryText,
  type DigestInput,
  type Review,
} from './prompts'
import type { ThumbnailProgress, ThumbnailStep } from './steps'

/**
 * The thumbnail generator, one node per step:
 *
 *   START → scope ─┬─► shortlist ◄─┐  (loops while more than `detailChapters` remain)
 *                  │       └───────┘
 *                  └─► digest → pickHook → gatherRefs → writePrompt → render → review ─┬─► END
 *                                                                                ▲        │
 *                                                                                └─ fix ◄─┘  (blocking issue, rounds left)
 *
 * It is a graph because of the shortlist loop. The hook pick reads ~3k tokens
 * of panel lines per chapter, which is right for a 6-chapter range and a
 * 600k-token request for a 200-chapter one — past most context windows, and
 * long before that the tail-position bias on HookPickSchema.chapterPeaks gets
 * worse. So a big range is first narrowed on its stored chapter summaries
 * (~150 tokens each) in windows, round after round, until `detailChapters`
 * remain; only those get the full panel digest. A range already that small
 * skips straight to `digest` and gets exactly the prompts it always did.
 *
 * Adding a step is one node and one edge.
 *
 * `review` is the quality gate: a vision model sees the prompt, the reference
 * panels and the image, and lists what is wrong (a person drawn twice, a wrong
 * face, broken hands, garbled title). A blocking issue sends the image to
 * `fix`, which EDITS that image rather than painting a new one, and back to
 * review. At most `fixRounds` repaints; the best-scoring image is what the run
 * returns, so a repaint that made things worse is not what the creator gets.
 *
 * Each step reports as it goes through `note()` — one call that writes the
 * log line AND streams it to the UI (ThumbnailDeps.onProgress), so what the
 * terminal says and what the user watches cannot drift apart.
 *
 * Every model, loader and IO call is injected (see ThumbnailDeps), never
 * imported: config.ts touches electron at module load, and this file has to
 * run under plain node in tools/checks/thumbnailGraph.check.ts.
 */

export interface SpanChapter {
  id: number
  chapterNumber: number
}

/** A chapter still in the running, with the summary the shortlist reads. */
export interface Candidate {
  chapter: SpanChapter
  summary: string
}

/** Structurally `ContentPart` from shared/llm — restated so this file imports nothing from main. */
export type WriterContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export interface ThumbnailPicker {
  readonly model?: string
  generateParsed<T extends Record<string, unknown>>(
    prompt: string,
    schema: InteropZodType<T>,
    options?: { accept?: (value: T) => boolean },
  ): Promise<T>
}

export interface ThumbnailWriter {
  readonly model?: string
  generateWithContent(parts: WriterContentPart[]): Promise<string>
}

/** Looks at the finished image, so it has to take images AND hold a schema. */
export interface ThumbnailReviewer {
  readonly model?: string
  generateParsedWithContent<T extends Record<string, unknown>>(parts: WriterContentPart[], schema: InteropZodType<T>): Promise<T>
}

/** Matches `~/core/logger`. The app must pass it, or nothing reaches main.log. */
export interface ThumbnailLogger {
  info(message: string): void
  warn(message: string): void
}

export interface ThumbnailDeps {
  /** Text reasoning: the shortlist rounds and the hook pick. */
  picker: ThumbnailPicker
  /** Reads the reference crops, so it has to take images. */
  writer: ThumbnailWriter
  /** Checks each painted image (the `review` step). */
  reviewer: ThumbnailReviewer
  /** Stored story summaries for these chapters. Chapters without one are simply absent. */
  loadSummaries(chapters: SpanChapter[]): ChapterSummaryText[]
  /** Everything buildDigest needs for these chapters. */
  loadDigestInput(chapters: SpanChapter[]): DigestInput
  /** Crops + encodes the panels the pick named (or a fallback). Must clean up its own files. */
  loadRefImages(panelRefs: string[], chapters: SpanChapter[], limit: number): Promise<{ panelIds: number[]; dataUrls: string[] }>
  renderImage(prompt: string, references: string[] | undefined): Promise<Buffer>
  /** Named in the render step's note, so a 2-minute wait says who it is waiting on. */
  imageModel?: string
  logger: ThumbnailLogger
  /** Live progress for the UI. Optional: checks and callers with no viewer leave it out. */
  onProgress?: (progress: ThumbnailProgress) => void
  signal?: AbortSignal
}

export interface ThumbnailGraphOptions {
  /** Most chapters the hook pick reads panel by panel. More than this → shortlist first. */
  detailChapters: number
  /** Chapters per shortlist call. */
  shortlistWindow: number
  /** Reference crops handed to the prompt writer. */
  refPanels: number
  /** Whether the crops also go to the image model — see thumbnailConfig.sendReferences. */
  sendReferences: boolean
  /** Most repaints after a failed review. 0 = review and report, never repaint. */
  fixRounds: number
}

/** Picks kept per window when a round has several. The last round keeps `detailChapters`. */
const KEEP_PER_WINDOW = 3

const ThumbnailState = Annotation.Root({
  // Inputs.
  seriesSlug: Annotation<string>,
  /** The range's chapters, in chapter order. */
  chapters: Annotation<SpanChapter[]>,
  titleText: Annotation<string>,
  userPrompt: Annotation<string>,

  // Working state, in the order the nodes fill it.
  candidates: Annotation<Candidate[]>,
  round: Annotation<number>,
  /** The chapters the digest covered — what `chapter:panel` refs resolve against. */
  span: Annotation<SpanChapter[]>,
  /** Not `digest`: LangGraph rejects a state key that shares a node's name. */
  digestText: Annotation<string>,
  pick: Annotation<{ hook: string; beats: string[]; panelRefs: string[]; titleText: string }>,
  refPanelIds: Annotation<number[]>,
  refDataUrls: Annotation<string[]>,
  prompt: Annotation<string>,

  /** Every image painted so far with its review, in order. */
  attempts: Annotation<Attempt[]>,
  /** Set by `review` when the loop is over; routes to END. */
  reviewed: Annotation<boolean>,

  // Output.
  bytes: Annotation<Buffer>,
})

interface Attempt {
  bytes: Buffer
  /** null = the review call itself failed, so nothing is known about this image. */
  review: Review | null
}

type State = typeof ThumbnailState.State
type Update = Partial<State>

/** What scope + shortlist need: no writer, reviewer or image model. The range intro passes only this. */
export type NarrowDeps = Pick<ThumbnailDeps, 'picker' | 'loadSummaries' | 'logger' | 'onProgress' | 'signal'>
export type NarrowOptions = Pick<ThumbnailGraphOptions, 'detailChapters' | 'shortlistWindow'>
type Narrowed = { candidates: Candidate[]; round: number }

function checkAborted(deps: Pick<ThumbnailDeps, 'signal'>): void {
  deps.signal?.throwIfAborted()
}

const chapterList = (chapters: SpanChapter[]) => chapters.map((c) => c.chapterNumber).join(',')

/** One line of what a step found: to main.log AND to whoever is watching. */
function note(
  deps: Pick<ThumbnailDeps, 'logger' | 'onProgress'>,
  step: ThumbnailStep,
  text: string,
  opts: { warn?: boolean; headline?: boolean } = {},
): void {
  deps.logger[opts.warn ? 'warn' : 'info'](`[thumbnail] ${text}`)
  deps.onProgress?.({ step, kind: 'note', text, headline: opts.headline })
}

/**
 * Decides what the rest of the graph works from. A small range is every
 * chapter as-is. A big one is every chapter that has a stored story summary —
 * the ones without are skipped, since a missing summary is a rare failure of
 * the narration stage and not worth a model call to patch. If NONE has one,
 * an even spread of `detailChapters` still beats reading all of them.
 */
function scopeNode(state: Pick<State, 'chapters'>, deps: NarrowDeps, opts: NarrowOptions): Narrowed {
  checkAborted(deps)
  const { chapters } = state
  if (chapters.length <= opts.detailChapters) {
    note(deps, 'scope', `${plural(chapters.length, 'chapter')} — reading every one`, { headline: true })
    return { candidates: chapters.map((chapter) => ({ chapter, summary: '' })), round: 0 }
  }

  const byNumber = new Map(chapters.map((c) => [c.chapterNumber, c]))
  const candidates = deps
    .loadSummaries(chapters)
    .filter((s) => s.text.trim() && byNumber.has(s.chapterNumber))
    .sort((a, b) => a.chapterNumber - b.chapterNumber)
    .map((s) => ({ chapter: byNumber.get(s.chapterNumber)!, summary: s.text }))

  if (candidates.length === 0) {
    note(deps, 'scope', `${chapters.length} chapters and none has a story summary — sampling ${opts.detailChapters} evenly`, {
      warn: true,
      headline: true,
    })
    return {
      candidates: spread(chapters, opts.detailChapters).map((chapter) => ({ chapter, summary: '' })),
      round: 0,
    }
  }
  const skipped = chapters.length - candidates.length
  note(
    deps,
    'scope',
    `${chapters.length} chapters — narrowing to ${opts.detailChapters} on their summaries` +
      (skipped > 0 ? ` (${skipped} without one skipped)` : ''),
    { headline: true },
  )
  return { candidates, round: 0 }
}

/**
 * One shortlist round: every window of candidates is asked for its strongest
 * few. Windows run one after another, not in parallel — a 200-chapter range is
 * ~9 calls, and firing them together is how a free-tier key hits its rate
 * limit. Each call's answer is trusted only for chapters it was actually
 * shown, and a window that answers nothing usable still yields one chapter,
 * so a round always shrinks the pool and the loop always ends.
 */
async function shortlistNode(
  state: Pick<State, 'candidates' | 'round' | 'userPrompt'>,
  deps: NarrowDeps,
  opts: NarrowOptions,
): Promise<Narrowed> {
  const round = state.round + 1
  const groups = windows(state.candidates, opts.shortlistWindow)
  const keep = groups.length === 1 ? opts.detailChapters : KEEP_PER_WINDOW
  const next: Candidate[] = []

  for (const [i, group] of groups.entries()) {
    checkAborted(deps)
    const first = group[0].chapter.chapterNumber
    const last = group[group.length - 1].chapter.chapterNumber
    note(deps, 'shortlist', `Round ${round}, window ${i + 1}/${groups.length}: chapters ${first}–${last}`)
    const byNumber = new Map(group.map((c) => [c.chapter.chapterNumber, c]))
    const prompt = buildShortlistPrompt(
      group.map((c) => ({ chapterNumber: c.chapter.chapterNumber, text: c.summary })),
      keep,
      state.userPrompt,
    )
    const result = await deps.picker.generateParsed(prompt, ShortlistSchema, {
      accept: (v) => v.picks.length > 0,
    })

    const kept: Candidate[] = []
    for (const p of result.picks) {
      const candidate = byNumber.get(p.chapter)
      if (!candidate || kept.includes(candidate)) continue
      kept.push(candidate)
      note(deps, 'shortlist', `kept ch${p.chapter}: ${p.moment ?? ''}`)
      if (kept.length >= keep) break
    }
    if (kept.length === 0) {
      const middle = group[Math.floor(group.length / 2)]
      note(deps, 'shortlist', `no usable pick in chapters ${first}–${last}; keeping ch${middle.chapter.chapterNumber}`, {
        warn: true,
      })
      kept.push(middle)
    }
    next.push(...kept)
  }

  // Tiny windows (a mis-set shortlistWindow) can keep as many as they were
  // given; cut rather than loop forever.
  const shrunk = next.length < state.candidates.length ? next : next.slice(0, opts.detailChapters)
  shrunk.sort((a, b) => a.chapter.chapterNumber - b.chapter.chapterNumber)
  note(
    deps,
    'shortlist',
    `Round ${round}: ${state.candidates.length} → ${shrunk.length} chapters [${chapterList(shrunk.map((c) => c.chapter))}]`,
    { headline: true },
  )
  return { candidates: shrunk, round }
}

/** One routing rule for both edges into the loop: too many chapters left → another round. */
export function routeCandidates(candidates: Candidate[], detailChapters: number): 'shortlist' | 'digest' {
  return candidates.length > detailChapters ? 'shortlist' : 'digest'
}

/**
 * scope + the shortlist loop on their own: the chapters of a span worth reading panel by panel. The same
 * nodes the graph runs, so the range intro (features/video/intro.ts) narrows a big range exactly like the
 * thumbnail does.
 */
export async function narrowRange(
  chapters: SpanChapter[],
  userPrompt: string,
  deps: NarrowDeps,
  opts: NarrowOptions,
): Promise<SpanChapter[]> {
  let state = scopeNode({ chapters }, deps, opts)
  while (routeCandidates(state.candidates, opts.detailChapters) === 'shortlist') {
    state = await shortlistNode({ ...state, userPrompt }, deps, opts)
  }
  return state.candidates.map((c) => c.chapter)
}

function digestNode(state: State, deps: ThumbnailDeps): Update {
  checkAborted(deps)
  const span = state.candidates.map((c) => c.chapter)
  const input = deps.loadDigestInput(span)
  if (input.panels.length === 0) {
    throw new Error(
      `Chapters ${chapterList(span)} have no narration or vision results yet — ` + 'run the pipeline through narration first.',
    )
  }
  note(deps, 'digest', `Read ${plural(input.panels.length, 'panel')} across ${plural(span.length, 'chapter')}`, {
    headline: true,
  })
  return { span, digestText: buildDigest(input) }
}

/**
 * The one call that decides whether the thumbnail is about the right thing.
 * The per-chapter survey is reported too: it is the record of what the model
 * considered before it chose, which is what gets asked for when the thumbnail
 * sold the wrong moment.
 */
async function pickHookNode(state: State, deps: ThumbnailDeps): Promise<Update> {
  checkAborted(deps)
  const { span } = state
  note(deps, 'pickHook', `Weighing ${plural(span.length, 'chapter')} with ${deps.picker.model ?? 'the model'}`)
  const pick = await deps.picker.generateParsed(buildHookPickPrompt(state.digestText, state.userPrompt), HookPickSchema, {
    accept: (v) => Boolean(v.hook.trim()),
  })
  // zod's `.default()` fills these at parse time, but generateParsed types
  // them from the schema's input side. Normalise once, here.
  const beats = pick.beats ?? []

  for (const [i, peak] of (pick.chapterPeaks ?? []).entries()) {
    note(deps, 'pickHook', `considered ${span[i] ? `ch${span[i].chapterNumber}` : `#${i + 1}`}: ${peak}`)
  }
  for (const [i, beat] of beats.entries()) note(deps, 'pickHook', `beat ${i + 1}: ${beat}`)
  deps.logger.info(`[thumbnail] panels: ${pick.panelRefs.join(', ') || 'none'} | reason: ${pick.reason ?? ''}`)
  // Last, so it is the line on screen when the step turns done.
  note(deps, 'pickHook', `Chose: ${pick.hook}`, { headline: true })

  return { pick: { hook: pick.hook, beats, panelRefs: pick.panelRefs, titleText: pick.title_text ?? '' } }
}

async function gatherRefsNode(state: State, deps: ThumbnailDeps, opts: ThumbnailGraphOptions): Promise<Update> {
  checkAborted(deps)
  const refs = await deps.loadRefImages(state.pick.panelRefs, state.span, opts.refPanels)
  note(
    deps,
    'gatherRefs',
    refs.dataUrls.length > 0
      ? `${plural(refs.dataUrls.length, 'reference panel')}: ${state.pick.panelRefs.join(', ')}`
      : 'No usable reference panel — the prompt carries the characters alone',
    { headline: true, warn: refs.dataUrls.length === 0 },
  )
  return { refPanelIds: refs.panelIds, refDataUrls: refs.dataUrls }
}

/** Writes the image prompt FROM the art, not from a template. */
async function writePromptNode(state: State, deps: ThumbnailDeps): Promise<Update> {
  checkAborted(deps)
  note(deps, 'writePrompt', `Reading the art with ${deps.writer.model ?? 'the vision model'}`)
  const title = (state.titleText.trim() || state.pick.titleText).trim()
  const parts: WriterContentPart[] = [
    { type: 'text', text: buildImagePromptInstructions(state.pick.hook, state.pick.beats, title, state.userPrompt) },
    ...state.refDataUrls.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
  ]
  const prompt = (await deps.writer.generateWithContent(parts))
    .trim()
    .replace(/^```[a-z]*\n?|```$/g, '')
    .trim()
  if (!prompt) throw new Error('The prompt writer returned nothing.')
  note(deps, 'writePrompt', `Prompt (${prompt.length} chars): ${prompt.slice(0, 200)}…`, { headline: true })
  return { prompt }
}

async function renderNode(state: State, deps: ThumbnailDeps, opts: ThumbnailGraphOptions): Promise<Update> {
  checkAborted(deps)
  // Said BEFORE the call: it is the longest step (~2 min observed), and it
  // used to be silent, so the run looked hung right where it was busiest.
  note(deps, 'render', `Painting with ${deps.imageModel ?? 'the image model'} — this usually takes 1–2 minutes`)
  // The writer was given the direction too, but it writes its own prose and can
  // compress the creator's ask out of it. This is the copy the image model reads.
  const prompt = imagePromptWithDirection(state.prompt, state.userPrompt)
  if (prompt !== state.prompt) note(deps, 'render', 'Your direction is attached to the image request verbatim')
  const bytes = await deps.renderImage(prompt, opts.sendReferences ? state.refDataUrls : undefined)
  note(deps, 'render', 'Image ready', { headline: true })
  return { bytes, attempts: [] }
}

const pngDataUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`

const blockingIssues = (review: Review | null) => (review?.issues ?? []).filter((i) => i.severity === 'blocking')

function describeIssues(review: Review): string {
  return review.issues
    .map((i) => `${i.severity === 'blocking' ? '' : '(minor) '}${i.kind.replace(/_/g, ' ')} — ${i.where || i.fix}`)
    .join('; ')
}

/**
 * The best image of the run: highest score, the later one on a tie (it has had more fixes).
 * An image whose review failed scores as unknown, below any reviewed one, so a repaint nobody
 * checked never replaces one that passed.
 */
export function bestAttempt(attempts: { review: Review | null }[]): number {
  let best = 0
  attempts.forEach((a, i) => {
    if ((a.review?.score ?? -1) >= (attempts[best].review?.score ?? -1)) best = i
  })
  return best
}

/**
 * Never throws for the review itself: the image is already paid for, and a review that failed
 * (a flaky call, a model that cannot hold the schema) must not throw it away. It is kept and
 * the failure is said out loud.
 */
async function reviewNode(state: State, deps: ThumbnailDeps, opts: ThumbnailGraphOptions): Promise<Update> {
  checkAborted(deps)
  const round = state.attempts.length
  note(deps, 'review', `Checking ${round === 0 ? 'the image' : `repaint ${round}`} with ${deps.reviewer.model ?? 'the vision model'}`)

  let review: Review | null = null
  try {
    const title = (state.titleText.trim() || state.pick.titleText).trim()
    // zod's `.default()` fills these at parse time, but generateParsed types them from the input side.
    const raw = await deps.reviewer.generateParsedWithContent(
      [
        {
          type: 'text',
          text: buildReviewPrompt(
            imagePromptWithDirection(state.prompt, state.userPrompt),
            state.pick.hook,
            title,
            state.refDataUrls.length,
          ),
        },
        ...state.refDataUrls.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
        { type: 'image_url', image_url: { url: pngDataUrl(state.bytes) } },
      ],
      ReviewSchema,
    )
    review = {
      score: Number(raw.score) || 0,
      issues: (raw.issues ?? []).map((i) => ({ ...i, where: i.where ?? '', fix: i.fix ?? '' })),
    }
  } catch (err) {
    if (deps.signal?.aborted) throw err
    note(deps, 'review', `Could not check the image, keeping it as painted: ${err instanceof Error ? err.message : String(err)}`, {
      warn: true,
    })
  }

  const attempts = [...state.attempts, { bytes: state.bytes, review }]
  if (review) {
    const blocking = blockingIssues(review)
    note(
      deps,
      'review',
      review.issues.length === 0 ? `No problems found (${review.score}/10)` : `${review.score}/10 — ${describeIssues(review)}`,
      { warn: blocking.length > 0 },
    )
    const roundsLeft = round < opts.fixRounds
    if (blocking.length > 0 && roundsLeft) return { attempts, reviewed: false }
  }

  // The loop is over: return the best image, not necessarily the last.
  const best = bestAttempt(attempts)
  const kept = attempts[best]
  const score = kept.review ? ` (${kept.review.score}/10)` : ''
  const headline = !kept.review
    ? 'Not checked'
    : blockingIssues(kept.review).length === 0
      ? `Passed${score}`
      : `Still has ${blockingIssues(kept.review).length} problem${blockingIssues(kept.review).length === 1 ? '' : 's'} after ${round} ${round === 1 ? 'fix' : 'fixes'}${score} — check it before uploading`
  if (best !== attempts.length - 1)
    note(deps, 'review', `Kept ${best === 0 ? 'the first image' : `repaint ${best}`}: it scored higher than the last`)
  note(deps, 'review', headline, { headline: true, warn: !kept.review || blockingIssues(kept.review).length > 0 })
  return { attempts, reviewed: true, bytes: kept.bytes }
}

/** An edit of the image just reviewed, told exactly what to fix. Fresh renders roll new problems. */
async function fixNode(state: State, deps: ThumbnailDeps, opts: ThumbnailGraphOptions): Promise<Update> {
  checkAborted(deps)
  const last = state.attempts[state.attempts.length - 1]
  const issues = blockingIssues(last.review)
  const round = state.attempts.length
  note(
    deps,
    'fix',
    `Repainting to fix ${issues.length} problem${issues.length === 1 ? '' : 's'} (round ${round} of ${opts.fixRounds}) — 1–2 minutes`,
  )
  const refs = opts.sendReferences ? state.refDataUrls : []
  const bytes = await deps.renderImage(buildImageFixPrompt(issues, refs.length > 0), [pngDataUrl(last.bytes), ...refs])
  note(deps, 'fix', `Repaint ${round} ready`, { headline: true })
  return { bytes }
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** Brackets a node with start / done / failed, so no node has to remember to. */
function reported(
  deps: ThumbnailDeps,
  step: ThumbnailStep,
  node: (state: State) => Update | Promise<Update>,
): (state: State) => Promise<Update> {
  return async (state) => {
    deps.onProgress?.({ step, kind: 'start', text: '' })
    try {
      const update = await node(state)
      deps.onProgress?.({ step, kind: 'done', text: '' })
      return update
    } catch (err) {
      deps.onProgress?.({ step, kind: 'failed', text: err instanceof Error ? err.message : String(err) })
      throw err
    }
  }
}

export interface ThumbnailGraphInput {
  seriesSlug: string
  /** The chapters this thumbnail is FOR — a range's members, or one chapter. */
  chapters: SpanChapter[]
  /** Baked into the image in bold by the image model. Empty = the pick's own title_text. */
  titleText: string
  /** The creator's saved direction. Empty = none. */
  userPrompt: string
}

export interface ThumbnailGraphResult {
  bytes: Buffer
  hook: string
  prompt: string
  refPanelIds: number[]
}

export function createThumbnailGraph(deps: ThumbnailDeps, opts: ThumbnailGraphOptions) {
  const graph = new StateGraph(ThumbnailState)
    .addNode(
      'scope',
      reported(deps, 'scope', (s) => scopeNode(s, deps, opts)),
    )
    .addNode(
      'shortlist',
      reported(deps, 'shortlist', (s) => shortlistNode(s, deps, opts)),
    )
    .addNode(
      'digest',
      reported(deps, 'digest', (s) => digestNode(s, deps)),
    )
    .addNode(
      'pickHook',
      reported(deps, 'pickHook', (s) => pickHookNode(s, deps)),
    )
    .addNode(
      'gatherRefs',
      reported(deps, 'gatherRefs', (s) => gatherRefsNode(s, deps, opts)),
    )
    .addNode(
      'writePrompt',
      reported(deps, 'writePrompt', (s) => writePromptNode(s, deps)),
    )
    .addNode(
      'render',
      reported(deps, 'render', (s) => renderNode(s, deps, opts)),
    )
    .addNode(
      'review',
      reported(deps, 'review', (s) => reviewNode(s, deps, opts)),
    )
    .addNode(
      'fix',
      reported(deps, 'fix', (s) => fixNode(s, deps, opts)),
    )
    .addEdge(START, 'scope')
    .addConditionalEdges('scope', (s) => routeCandidates(s.candidates, opts.detailChapters), ['shortlist', 'digest'])
    .addConditionalEdges('shortlist', (s) => routeCandidates(s.candidates, opts.detailChapters), ['shortlist', 'digest'])
    .addEdge('digest', 'pickHook')
    .addEdge('pickHook', 'gatherRefs')
    .addEdge('gatherRefs', 'writePrompt')
    .addEdge('writePrompt', 'render')
    .addEdge('render', 'review')
    .addConditionalEdges('review', (s) => (s.reviewed ? END : 'fix'), ['fix', END])
    .addEdge('fix', 'review')
    .compile()

  return {
    async run(input: ThumbnailGraphInput): Promise<ThumbnailGraphResult> {
      const chapters = [...input.chapters].sort((a, b) => a.chapterNumber - b.chapterNumber)
      if (chapters.length === 0) throw new Error('No chapters to build a thumbnail from.')
      const out = await graph.invoke({ ...input, chapters })
      return { bytes: out.bytes, hook: out.pick.hook, prompt: out.prompt, refPanelIds: out.refPanelIds }
    },
  }
}

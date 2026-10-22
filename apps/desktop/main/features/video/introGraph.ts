import { Annotation, END, START, StateGraph } from '@langchain/langgraph'
import type { InteropZodType } from '@langchain/core/utils/types'
// Relative, not ~/: tools/checks/introGraph.check.ts runs this under plain node.
import { narrowRange, type NarrowOptions, type SpanChapter } from '../thumbnail/graph'
import type { ChapterSummaryText } from '../thumbnail/prompts'
import { spread } from '../thumbnail/prompts'
import { INTRO } from './intro.config'
import { isCompleteIntro, type IntroBeat } from './introScript'
import {
  buildRevisePrompt,
  buildScenePickPrompt,
  buildWritePrompt,
  IntroSchema,
  ScenePickSchema,
  type IntroBriefInput,
  type IntroOutput,
  type IntroOverviewInput,
  type PanelDetail,
  type ScenePick,
} from './prompts/intro'

/**
 * The range intro as a fixed graph (plan 22), the thumbnail graph's shape at a smaller size:
 *
 *   START → scope → pickScene → write → check ─┬─► END
 *                                      ▲       │
 *                                      └ revise ◄┘  (a broken rule, rounds left)
 *
 * scope narrows a big range on its chapter summaries (the thumbnail's own narrowRange). pickScene reads every
 * panel's stored detail and picks the scene the video opens on. write tells that scene from its panels in full
 * and hands into chapter one's first recorded line. check is the editor's own validation; a broken rule goes
 * back to the model once with exactly what to fix, instead of being cut silently. Two calls, three at most,
 * plus the shortlist rounds of a range over `detailChapters`.
 *
 * Models, loaders and the checker are injected (IntroGraphDeps), never imported, so the graph runs under plain
 * node in tools/checks/introGraph.check.ts. The wiring is intro.ts.
 */

export interface IntroModel {
  readonly model?: string
  generateParsed<T extends Record<string, unknown>>(
    prompt: string,
    schema: InteropZodType<T>,
    options?: { accept?: (value: T) => boolean },
  ): Promise<T>
}

export interface IntroGraphDeps {
  model: IntroModel
  /** Stored story summaries for these chapters (what scope narrows a big range on). */
  loadSummaries(chapters: SpanChapter[]): ChapterSummaryText[]
  /** Every panel of a chapter with its stored detail, in reading order. */
  panels(chapterNumber: number): PanelDetail[]
  /** Resolves panel refs and validates (introScript.normalizeScript): exactly what the editor's save runs. */
  check(output: IntroOutput): { beats: IntroBeat[]; problems: string[] }
  logger: { info(message: string): void; warn(message: string): void }
  signal?: AbortSignal
}

export interface IntroGraphInput {
  /** The range's chapters, in play order. */
  chapters: SpanChapter[]
  /** Earlier chapters a recap draws on (empty without one). */
  earlier: number[]
  brief: IntroBriefInput
  overview: IntroOverviewInput
}

export interface IntroGraphResult {
  beats: IntroBeat[]
  /** What the final script still breaks (lines normalizeScript dropped); empty when it passed. */
  problems: string[]
  scene: string
}

const IntroState = Annotation.Root({
  chapters: Annotation<SpanChapter[]>,
  earlier: Annotation<number[]>,
  brief: Annotation<IntroBriefInput>,
  overview: Annotation<IntroOverviewInput>,
  span: Annotation<SpanChapter[]>,
  pick: Annotation<ScenePick>,
  /** The write prompt, kept so a revise sends the same material back. */
  writePrompt: Annotation<string>,
  output: Annotation<IntroOutput>,
  beats: Annotation<IntroBeat[]>,
  problems: Annotation<string[]>,
  round: Annotation<number>,
})
type State = typeof IntroState.State
type Update = Partial<State>

/** The model owes a hook and the rewind line; anything less is retried by generateParsed, not checked later. */
const writeAccept = (v: IntroOutput) => v.hook.length >= INTRO.beats.hook.min && Boolean(v.pivot?.line.trim())

/** The chosen scene's panels plus `sceneContextPanels` on either side; the pick's span is clamped to the chapter. */
export function scenePanels(all: PanelDetail[], pick: Pick<ScenePick, 'fromPanel' | 'toPanel'>): PanelDetail[] {
  const from = Math.min(pick.fromPanel, pick.toPanel)
  const to = Math.min(Math.max(pick.fromPanel, pick.toPanel), from + INTRO.scenePanels.max - 1)
  const first = all.findIndex((p) => p.panelIndex >= from)
  if (first < 0) return all.slice(-INTRO.scenePanels.max)
  let last = all.findIndex((p) => p.panelIndex > to)
  if (last < 0) last = all.length
  return all.slice(Math.max(0, first - INTRO.sceneContextPanels), last + INTRO.sceneContextPanels)
}

export function createIntroGraph(deps: IntroGraphDeps, opts: NarrowOptions) {
  const { model, logger } = deps
  const panelsOf = (chapters: number[]) => chapters.flatMap((n) => deps.panels(n))

  async function scope(state: State): Promise<Update> {
    const span = await narrowRange(
      state.chapters,
      state.brief.direction ?? '',
      { picker: model, loadSummaries: deps.loadSummaries, logger, signal: deps.signal },
      opts,
    )
    return { span, round: 0 }
  }

  async function pickScene(state: State): Promise<Update> {
    deps.signal?.throwIfAborted()
    const numbers = state.span.map((c) => c.chapterNumber)
    const panels = panelsOf(numbers)
    if (panels.length === 0)
      throw new Error(`Chapters ${numbers.join(',')} have no narration or vision yet — run the pipeline through narration first.`)
    logger.info(
      `[intro] picking the scene from ${panels.length} panels across chapters [${numbers.join(',')}] with ${model.model ?? 'the model'}`,
    )
    const pick = await model.generateParsed(buildScenePickPrompt(state.brief, state.overview, panels), ScenePickSchema, {
      accept: (v) => numbers.includes(v.chapter) && deps.panels(v.chapter).some((p) => p.panelIndex >= Math.min(v.fromPanel, v.toPanel)),
    })
    for (const m of pick.chapterMoments ?? []) logger.info(`[intro] considered: ${m}`)
    logger.info(`[intro] scene: ch${pick.chapter} ${pick.fromPanel}-${pick.toPanel}: ${pick.scene} | question: ${pick.question}`)
    return { pick }
  }

  async function write(state: State): Promise<Update> {
    deps.signal?.throwIfAborted()
    const earlierPanels = state.earlier.flatMap((n) => spread(deps.panels(n), INTRO.recapPanelsPerChapter))
    const writePrompt = buildWritePrompt(state.brief, state.overview, {
      pick: state.pick,
      scenePanels: scenePanels(deps.panels(state.pick.chapter), state.pick),
      earlierPanels,
    })
    logger.info(`[intro] writing (${writePrompt.length} chars of prompt)`)
    const output = await model.generateParsed(writePrompt, IntroSchema, { accept: writeAccept })
    return { writePrompt, output }
  }

  function check(state: State): Update {
    const { beats, problems } = deps.check(state.output)
    for (const p of problems) logger.warn(`[intro] round ${state.round}: ${p}`)
    return { beats, problems }
  }

  async function revise(state: State): Promise<Update> {
    deps.signal?.throwIfAborted()
    logger.info(`[intro] revising: ${state.problems.length} problem(s)`)
    const output = await model.generateParsed(buildRevisePrompt(state.writePrompt, state.output, state.problems), IntroSchema, {
      accept: writeAccept,
    })
    return { output, round: state.round + 1 }
  }

  const graph = new StateGraph(IntroState)
    .addNode('scope', scope)
    .addNode('pickScene', pickScene)
    .addNode('write', write)
    .addNode('check', check)
    .addNode('revise', revise)
    .addEdge(START, 'scope')
    .addEdge('scope', 'pickScene')
    .addEdge('pickScene', 'write')
    .addEdge('write', 'check')
    .addConditionalEdges('check', (s) => (s.problems.length > 0 && s.round < INTRO.reviseRounds ? 'revise' : END), ['revise', END])
    .addEdge('revise', 'check')
    .compile()

  return {
    async run(input: IntroGraphInput): Promise<IntroGraphResult> {
      if (input.chapters.length === 0) throw new Error('No chapters to write an intro for.')
      const out = await graph.invoke(input, { signal: deps.signal })
      if (!isCompleteIntro(out.beats)) {
        throw new Error(`The intro came back incomplete (${out.problems.join('; ') || 'no lines'}). Try again or change the direction.`)
      }
      return { beats: out.beats, problems: out.problems, scene: out.pick.scene }
    },
  }
}

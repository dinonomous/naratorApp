import { Annotation, END, START, StateGraph } from '@langchain/langgraph'
import type { InteropZodType } from '@langchain/core/utils/types'
// Relative, not ~/: tools/checks/shortsGraph.check.ts runs this under plain node.
import { clampToDisjointRanges, coverAllSegments } from '../narration/graph'
import { estimateTokens } from './brief'
import {
  buildScopePrompt,
  buildTagPrompt,
  buildWritePrompt,
  parseWriting,
  ScopeSchema,
  TagSchema,
  type Scope,
  type TagOutput,
  type Written,
} from './prompts'
import { normalizeShortScript, type ShortContext, type ShortScript } from './script'
import { SHORTS } from './shorts.config'

/**
 * The Shorts writer as a fixed graph (plan 32 S7), the intro graph's shape:
 *
 *   START → scope → write → tag → check ─┬─► END
 *                    ▲                    │
 *                    └──── (revise) ◄─────┘   a broken rule, rounds left: write + tag again, problems listed
 *
 * scope (`general`) picks the chapters from the series part of the brief. write (`narrate`) tells the story in
 * free prose: no panel ids. tag (`general`) cuts each sentence's words into ranges, one panel each, and the ranges
 * are forced disjoint and complete (narration's clampToDisjointRanges + coverAllSegments), so the words stay the
 * writer's. check is the editor's own validator. A script with problems is still returned: the editor shows them.
 *
 * Models and loaders are injected (ShortsGraphDeps), so the graph runs under plain node in the check. generate.ts
 * wires the real ones.
 */

export interface StructuredModel {
  readonly model?: string
  generateParsed<T extends Record<string, unknown>>(
    prompt: string,
    schema: InteropZodType<T>,
    options?: { accept?: (value: T) => boolean },
  ): Promise<T>
}
export interface ProseModel {
  readonly model?: string
  generate(prompt: string): Promise<string>
}

export interface ShortsGraphDeps {
  /** scope and tag. */
  general: StructuredModel
  /** write. */
  narrate: ProseModel
  /** Chapters that have narration: what scope may choose from. */
  narrated: number[]
  /** The brief's series part for this direction. */
  seriesPart(direction: string): string
  /** The brief's chapters part for the chosen chapters. */
  chaptersPart(chapters: number[]): string
  /** The panels these chapters hold, for validation. */
  context(chapters: number[]): ShortContext
  logger: { info(message: string): void; warn(message: string): void }
  signal?: AbortSignal
}

export interface ShortsGraphResult {
  script: ShortScript
  /** What the final script still breaks; empty when it passed. */
  problems: string[]
  title: string
  hook: string
}

const ShortsState = Annotation.Root({
  direction: Annotation<string>,
  /** Chapters the creator fixed; scope still writes the hook and title, but may not change them. */
  only: Annotation<number[] | undefined>,
  series: Annotation<string>,
  pick: Annotation<Scope>,
  chapters: Annotation<number[]>,
  chaptersText: Annotation<string>,
  written: Annotation<Written>,
  sentences: Annotation<Parameters<typeof normalizeShortScript>[0]['sentences']>,
  script: Annotation<ShortScript>,
  problems: Annotation<string[]>,
  /** How many times check has run. */
  checks: Annotation<number>,
})
type State = typeof ShortsState.State
type Update = Partial<State>

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length

export function createShortsGraph(deps: ShortsGraphDeps) {
  const { general, narrate, logger } = deps
  const narrated = new Set(deps.narrated)

  async function scope(state: State): Promise<Update> {
    deps.signal?.throwIfAborted()
    const series = deps.seriesPart(state.direction)
    logger.info(
      `[shorts] series part ${series.length} chars (~${estimateTokens(series)} tokens); scoping with ${general.model ?? 'the model'}`,
    )
    const pick = await general.generateParsed(buildScopePrompt(series, state.only), ScopeSchema, {
      accept: (v) =>
        state.only !== undefined ||
        (v.chapters.length > 0 && v.chapters.length <= SHORTS.writer.maxChapters && v.chapters.every((n) => narrated.has(n))),
    })
    const chapters = state.only ?? [...new Set(pick.chapters)].sort((a, b) => a - b)
    const chaptersText = deps.chaptersPart(chapters)
    logger.info(
      `[shorts] chapters [${chapters.join(',')}] hook: ${pick.hook} | chapters part ${chaptersText.length} chars (~${estimateTokens(chaptersText)} tokens)`,
    )
    return { series, pick, chapters, chaptersText, problems: [], checks: 0 }
  }

  async function write(state: State): Promise<Update> {
    deps.signal?.throwIfAborted()
    const prompt = buildWritePrompt({
      series: state.series,
      chapters: state.chaptersText,
      hook: state.pick.hook,
      previous: state.written,
      problems: state.problems,
    })
    logger.info(`[shorts] writing (${prompt.length} chars of prompt) with ${narrate.model ?? 'the model'}`)
    const written = parseWriting(await narrate.generate(prompt))
    if (written.sentences.length === 0) throw new Error('The writer returned no sentences. Try again.')
    return { written }
  }

  async function tag(state: State): Promise<Update> {
    deps.signal?.throwIfAborted()
    const texts = state.written.sentences.map((s) => s.text)
    const prompt = buildTagPrompt({ sentences: texts, chapters: state.chaptersText, problems: state.problems })
    logger.info(`[shorts] tagging ${texts.length} sentences (${prompt.length} chars of prompt)`)
    const result = await general.generateParsed(prompt, TagSchema)
    const panels = deps.context(state.chapters).panels
    return {
      sentences: state.written.sentences.map((s, i) => ({
        ...s,
        shots: shotsFor(panels, i + 1, wordCount(s.text), result, state.chapters),
      })),
    }
  }

  /** One sentence's shots: unknown panels dropped first (their words go to a real panel), then disjoint and complete. */
  function shotsFor(panels: ShortContext['panels'], sentence: number, words: number, result: TagOutput, chapters: number[]) {
    const usable = (id: number) => {
      const p = panels.get(id)
      return p !== undefined && !p.textOnly && chapters.includes(p.chapterNumber)
    }
    const mine = result.shots
      .filter((s) => s.sentence === sentence && s.from !== undefined && Number(s.from) <= words)
      .filter((s) => {
        const ok = usable(Number(s.panelId))
        if (!ok) logger.warn(`[shorts] tag chose panel ${s.panelId} for sentence ${sentence}: not usable, its words go to the next panel`)
        return ok
      })
      // clampToDisjointRanges orders by `panel_id`; in a short that is the model's own order, not the panel's id.
      .map((s, i) => ({ ...s, panel_id: i + 1, to: Math.min(Number(s.to), words) }))
    return coverAllSegments(clampToDisjointRanges(mine), words).map((r) => ({
      panelId: Number(r.panelId),
      atWord: Number(r.from) - 1,
      effect: r.effect ?? 'push-in',
      ...(r.flash ? { flash: true } : {}),
    }))
  }

  function check(state: State): Update {
    const { script, problems } = normalizeShortScript(
      { chapters: state.chapters, sentences: state.sentences, cta: state.written.cta, postCopy: state.written.postCopy },
      deps.context(state.chapters),
    )
    for (const p of problems) logger.warn(`[shorts] check ${state.checks + 1}: ${p}`)
    return { script, problems, checks: state.checks + 1 }
  }

  const graph = new StateGraph(ShortsState)
    .addNode('scope', scope)
    .addNode('write', write)
    .addNode('tag', tag)
    .addNode('check', check)
    .addEdge(START, 'scope')
    .addEdge('scope', 'write')
    .addEdge('write', 'tag')
    .addEdge('tag', 'check')
    .addConditionalEdges('check', (s) => (s.problems.length > 0 && s.checks <= SHORTS.writer.reviseRounds ? 'write' : END), ['write', END])
    .compile()

  return {
    /** `chapters`: the range the creator picked (kept as is); without it scope chooses. */
    async run(input: { direction: string; chapters?: number[] }): Promise<ShortsGraphResult> {
      if (deps.narrated.length === 0)
        throw new Error('No chapter of this series has narration yet: run the pipeline through narration first.')
      const only = input.chapters?.length ? [...new Set(input.chapters)].sort((a, b) => a - b) : undefined
      const unnarrated = only?.filter((n) => !narrated.has(n))
      if (unnarrated?.length) throw new Error(`Chapter ${unnarrated.join(', ')} has no narration yet.`)
      const out = await graph.invoke({ direction: input.direction, only }, { signal: deps.signal })
      return { script: out.script, problems: out.problems, title: (out.pick.title ?? '').trim(), hook: out.pick.hook }
    },
  }
}

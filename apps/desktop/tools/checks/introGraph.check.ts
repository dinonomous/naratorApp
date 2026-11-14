/**
 * The intro graph's flow with a stub model (plan 22): pickScene reads every panel, write gets the chosen scene
 * in full, and a script that breaks a rule goes back once with exactly what to fix. What is pinned fails
 * silently if it slips: the intro still comes out, it is just written from the wrong panels, never revised, or
 * revised forever.
 */
import assert from 'node:assert/strict'
import { INTRO } from '../../main/features/video/intro.config'
import { createIntroGraph, scenePanels } from '../../main/features/video/introGraph'
import { normalizeScript, type IntroBeat } from '../../main/features/video/introScript'
import { buildWritePrompt, type IntroOutput, type PanelDetail } from '../../main/features/video/prompts/intro'
import { EMOTIONS } from '../../main/features/narration/pacing/config'

// The write prompt names the emotions the voice can use: narration's own EMOTIONS, never a second list.
{
  const writePrompt = buildWritePrompt(
    { style: 'hook', ask: 'none', firstChapter: 1 },
    { series: undefined, cast: [], chapters: [{ chapterNumber: 1, panelCount: 1, summary: 's' }], earlier: [], openingLines: [] },
    { pick: { scene: 's', question: 'q', chapter: 1, fromPanel: 1, toPanel: 1 }, scenePanels: [], earlierPanels: [] },
  )
  assert.ok(writePrompt.includes(`emotion is one of ${EMOTIONS.join(', ')}.`), 'the emotion list must come from EMOTIONS')
}

const detail = (chapterNumber: number, panelIndex: number): PanelDetail => ({
  chapterNumber,
  panelIndex,
  narration: `Narration ${chapterNumber}:${panelIndex}.`,
  emotion: 'tension',
  scene: `Seen ${chapterNumber}:${panelIndex}.`,
  continuity: '',
  environment: '',
  dialogue: panelIndex === 12 ? 'rin: "Five seconds."' : '',
})
const chapters = { 7: Array.from({ length: 30 }, (_, i) => detail(7, i + 1)), 8: Array.from({ length: 30 }, (_, i) => detail(8, i + 1)) }
const id = (ch: number, idx: number) => ch * 1000 + idx
const allowed = { hook: new Set([...chapters[7], ...chapters[8]].map((p) => id(p.chapterNumber, p.panelIndex))), recap: new Set<number>() }

const line = (ch: number, idx: number, text = 'She stands in the doorway and does not move.') => ({
  panel: `${ch}:${idx}`,
  line: text,
  emotion: 'tension',
  intensity: 0.8,
})
const good: IntroOutput = {
  hook: [line(8, 10), line(8, 11), line(8, 12)],
  pivot: line(8, 13, 'So how did a nanny end up here? We have to go back.'),
}
const overCap: IntroOutput = { ...good, hook: [...good.hook, line(8, 14, Array.from({ length: 40 }, () => 'word').join(' '))] }

function run(writeAnswer: IntroOutput) {
  const calls: { kind: string; prompt: string }[] = []
  const graph = createIntroGraph(
    {
      model: {
        model: 'stub',
        generateParsed: async <T extends Record<string, unknown>>(prompt: string) => {
          const kind = prompt.startsWith('You are choosing the scene')
            ? 'pick'
            : prompt.includes('IT BREAKS THESE RULES')
              ? 'revise'
              : 'write'
          calls.push({ kind, prompt })
          if (kind === 'pick')
            return {
              chapterMoments: ['7: a', '8: b'],
              scene: 'The study',
              question: 'Why?',
              chapter: 8,
              fromPanel: 10,
              toPanel: 14,
            } as unknown as T
          return (kind === 'revise' ? good : writeAnswer) as unknown as T
        },
      },
      loadSummaries: () => [],
      panels: (n) => chapters[n as 7 | 8] ?? [],
      check: (output) => {
        const beats: Partial<IntroBeat>[] = [
          ...output.hook.map((l) => ({ part: 'hook' as const, l })),
          ...(output.pivot ? [{ part: 'pivot' as const, l: output.pivot }] : []),
        ].map(({ part, l }) => {
          const [ch, idx] = l.panel.split(':').map(Number)
          return { part, panelId: id(ch, idx), text: l.line, emotion: 'tension' as const, intensity: 0.8 }
        })
        return normalizeScript(beats, allowed, { style: 'hook', ask: 'none' })
      },
      logger: { info: () => {}, warn: () => {} },
    },
    { detailChapters: 10, shortlistWindow: 25 },
  )
  const overview = { series: undefined, cast: [], chapters: [], earlier: [], openingLines: ['It all starts on a rainy night.'] }
  return {
    calls,
    result: graph.run({
      chapters: [
        { id: 1, chapterNumber: 7 },
        { id: 2, chapterNumber: 8 },
      ],
      earlier: [],
      brief: { style: 'hook', ask: 'none', firstChapter: 7 },
      overview,
    }),
  }
}

void (async () => {
  // A clean script: pick, write, done. Two calls.
  {
    const { calls, result } = run(good)
    const out = await result
    assert.deepEqual(
      calls.map((c) => c.kind),
      ['pick', 'write'],
    )
    assert.equal(out.beats.length, 4)
    assert.deepEqual(out.problems, [])
    // The pick reads every panel of every chapter, not a sample.
    assert.ok(calls[0].prompt.includes('7:1 |') && calls[0].prompt.includes('7:30 |') && calls[0].prompt.includes('8:30 |'))
    // The writer gets the chosen scene with its context panels, in full, and nothing far from it.
    assert.ok(calls[1].prompt.includes('said: rin: "Five seconds."'))
    assert.ok(calls[1].prompt.includes(`8:${10 - INTRO.sceneContextPanels} |`) && !calls[1].prompt.includes('8:1 |'))
    assert.ok(calls[1].prompt.includes('- It all starts on a rainy night.'))
  }

  // A script that breaks a rule is revised once, with the problem named, then accepted.
  {
    const { calls, result } = run(overCap)
    const out = await result
    assert.deepEqual(
      calls.map((c) => c.kind),
      ['pick', 'write', 'revise'],
    )
    assert.ok(calls[2].prompt.includes(`is over ${INTRO.maxWords.hook} words`))
    assert.deepEqual(out.problems, [])
  }

  // scenePanels: context on both sides, clamped to the chapter, a runaway span cut to scenePanels.max.
  {
    const all = chapters[7]
    const window = scenePanels(all, { fromPanel: 1, toPanel: 4 })
    assert.equal(window[0].panelIndex, 1, 'no context before the first panel')
    assert.equal(window[window.length - 1].panelIndex, 4 + INTRO.sceneContextPanels)
    const runaway = scenePanels(all, { fromPanel: 2, toPanel: 300 })
    assert.ok(runaway.length <= INTRO.scenePanels.max + 2 * INTRO.sceneContextPanels)
    assert.equal(scenePanels(all, { fromPanel: 9, toPanel: 5 })[INTRO.sceneContextPanels].panelIndex, 5, 'a reversed span still works')
  }

  console.log('introGraph.check.ts OK')
})().catch((err) => {
  console.error(err)
  process.exit(1)
})

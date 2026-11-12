/**
 * Wiring check for graph.ts's two phases. Stubbed LLM — no API quota, no
 * Electron, no DB.
 *
 * The phases are separate graphs so narrationStage can pipeline them
 * (narrate batch N+1 while tag batch N is still running), so the checks that
 * matter most here are the ones proving they are genuinely independent:
 * tag must not need a prior narrate on the same graph instance, and two
 * phases in flight at once must not tread on each other's state.
 */
import assert from 'node:assert/strict'
import { clampToDisjointRanges, coverAllSegments, createNarrationGraph, type TagInput } from '../../main/features/narration/graph'
import { dropRepeatedOpening, joinSegments, splitIntoSegments } from '../../main/features/narration/prompts/narration'

function stubLlm(opts: { narrate: (prompt: string) => string; tag: (prompt: string) => unknown }) {
  const calls: string[] = []
  return {
    calls,
    llm: {
      generate: async (prompt: string) => {
        calls.push('narrate')
        return opts.narrate(prompt)
      },
      generateParsed: async <T>(prompt: string) => {
        calls.push('tag')
        return opts.tag(prompt) as T
      },
    },
  }
}

const panelFacts: TagInput['panelFacts'] = [
  { panelId: 1, scene: 'Jonas corners the guard.', environment: 'Tense, confrontational.' },
  { panelId: 2, scene: 'The guard backs down.', environment: 'Quiet aftermath.' },
  { panelId: 3, scene: 'Nothing happens.', environment: null },
]
const expectedIds = [1, 2, 3]
const DRAFT = 'Jonas confronts the guard. The guard backs down.'

const twoChunks = {
  chunks: [
    { panel_id: 1, from: 1, to: 1, emotion: 'tension', intensity: 0.7, open_hook: '', resolved_hook: '' },
    { panel_id: 2, from: 2, to: 2, emotion: 'neutral', intensity: 0.3, open_hook: '', resolved_hook: '' },
    // panel 3 claims no segments — nothing in the prose corresponds to it
    { panel_id: 3, from: 0, to: 0, emotion: 'neutral', intensity: 0.2, open_hook: '', resolved_hook: '' },
  ],
}

function makeGraph(opts: { narrate: (p: string) => string; tag: (p: string) => unknown }) {
  const { llm, calls } = stubLlm(opts)
  return {
    calls,
    graph: createNarrationGraph({ narrate: llm, tag: llm }, new AbortController().signal, {}),
  }
}

async function main() {
  // The two phases must be able to run on DIFFERENT models: narrate returns
  // plain prose and can use a model picked for how it writes, tag has to hold a
  // JSON schema. A graph that quietly used one for both would look identical
  // here until the bill or the attribution quality moved.
  {
    const seen: string[] = []
    const mk = (tag: string) => ({
      generate: async () => {
        seen.push(`narrate:${tag}`)
        return DRAFT
      },
      generateParsed: async <T>() => {
        seen.push(`tag:${tag}`)
        return twoChunks as T
      },
    })
    const g = createNarrationGraph({ narrate: mk('A'), tag: mk('B') }, new AbortController().signal, {})
    const text = await g.narrate({ prompt: 'p' })
    await g.tag({ narratedText: text, expectedIds, openHooks: [], panelFacts })
    assert.deepEqual(seen, ['narrate:A', 'tag:B'], 'each phase must use its own llm')
  }

  // 0. `system` reaches the model as its own option: narrate's from the caller, tag's from TAG_OUTPUT.
  {
    const systems: (string | undefined)[] = []
    const llm = {
      generate: async (_p: string, o?: { system?: string }) => (systems.push(o?.system), DRAFT),
      generateParsed: async <T>(_p: string, _s: unknown, o?: { system?: string }) => (systems.push(o?.system), twoChunks as T),
    }
    const g = createNarrationGraph({ narrate: llm, tag: llm }, new AbortController().signal, {})
    const text = await g.narrate({ prompt: 'user', system: 'the contract' })
    await g.tag({ narratedText: text, expectedIds, openHooks: [], panelFacts })
    assert.equal(systems[0], 'the contract')
    assert.ok(systems[1]?.includes('SEGMENTS'), 'tag sends its own output contract as the system message')
  }

  // 1. The two phases run as two calls, in that order, and nothing else fires.
  {
    const { graph, calls } = makeGraph({ narrate: () => DRAFT, tag: () => twoChunks })
    const narratedText = await graph.narrate({ prompt: '## Panel facts\noriginal batch prompt' })
    assert.equal(narratedText, DRAFT, 'narrate must return its prose to the caller')
    assert.deepEqual(calls, ['narrate'], 'narrate must not trigger tag on its own')

    const { chunks } = await graph.tag({ narratedText, expectedIds, openHooks: [], panelFacts })
    assert.deepEqual(calls, ['narrate', 'tag'])

    // 2. Panel 3 got nothing from tag's attribution — skipped entirely, never
    //    reaches the result (no empty-narration row).
    assert.equal(chunks.length, 2)
    assert.deepEqual(
      chunks.map((c) => c.panelId),
      [1, 2],
    )

    // 3. The final text is exactly what tag attributed (which is exactly what
    //    narrate wrote, per TAG_OUTPUT's "extract verbatim" contract) — tag
    //    cannot compose new narration, only slice narrate's prose.
    assert.equal(chunks[0].narration, 'Jonas confronts the guard.')
    assert.equal(chunks[1].narration, 'The guard backs down.')
    assert.equal(chunks[0].emotion, 'tension')
    assert.equal(chunks[0].intensity, 0.7)
  }

  // 4. tag reads the narration it was HANDED, not anything narrate left behind
  //    on the graph. This is what makes it safe to tag batch N with batch N+1's
  //    narrate already running on the same graph instance.
  {
    let seenPrompt = ''
    const { graph } = makeGraph({
      narrate: () => 'prose from a LATER batch',
      tag: (prompt: string) => {
        seenPrompt = prompt
        return { chunks: [{ panel_id: 1, from: 1, to: 1, emotion: 'neutral', intensity: 0.2, open_hook: '', resolved_hook: '' }] }
      },
    })
    const tagInFlight = graph.tag({ narratedText: 'Handed in.', expectedIds, openHooks: [], panelFacts })
    // narrate for the next batch starts while that tag is still pending
    await graph.narrate({ prompt: 'next batch' })
    await tagInFlight
    assert.ok(seenPrompt.includes('Handed in.'), 'tag must use the narration passed to it')
    assert.ok(!seenPrompt.includes('prose from a LATER batch'), 'a concurrent narrate must not leak its output into an in-flight tag')
  }

  // 5. tag works with no prior narrate on this graph at all — the phases hold
  //    no shared state between invocations.
  {
    const { graph, calls } = makeGraph({ narrate: () => DRAFT, tag: () => twoChunks })
    const { chunks } = await graph.tag({ narratedText: DRAFT, expectedIds, openHooks: [], panelFacts })
    assert.equal(chunks.length, 2)
    assert.deepEqual(calls, ['tag'], 'tag must not require narrate to have run first')
  }

  // 6. A hallucinated panel_id (outside expectedIds) from tag never reaches the result.
  {
    const { graph } = makeGraph({
      narrate: () => 'Real content.',
      tag: () => ({
        chunks: [
          { panel_id: 1, from: 1, to: 1, emotion: 'neutral', intensity: 0.2, open_hook: '', resolved_hook: '' },
          { panel_id: 99, from: 1, to: 1, emotion: 'neutral', intensity: 0.2, open_hook: '', resolved_hook: '' },
        ],
      }),
    })
    const { chunks } = await graph.tag({ narratedText: 'Real content.', expectedIds, openHooks: [], panelFacts })
    assert.deepEqual(
      chunks.map((c) => c.panelId),
      [1],
      'a panel_id outside expectedIds must be dropped, not silently added',
    )
  }

  // 7. An empty draft short-circuits tag rather than spending a call on nothing.
  {
    const { graph, calls } = makeGraph({ narrate: () => '', tag: () => ({ chunks: [] }) })
    const narratedText = await graph.narrate({ prompt: 'p' })
    const { chunks } = await graph.tag({ narratedText, expectedIds, openHooks: [], panelFacts })
    assert.equal(chunks.length, 0)
    assert.ok(!calls.includes('tag'), 'tag must not call the model when nothing was narrated')
  }

  // 8. A tag failure loses that batch's chunks but must not reject — the
  //    pipeline awaits it a batch later, and a throw there would kill the run.
  {
    const { graph } = makeGraph({
      narrate: () => DRAFT,
      tag: () => {
        throw new Error('simulated tag failure')
      },
    })
    const { chunks } = await graph.tag({ narratedText: DRAFT, expectedIds, openHooks: [], panelFacts })
    assert.deepEqual(chunks, [], 'a failed tag degrades to an empty batch, it does not reject')
  }

  // 9. Segments are the whole defence against tag rewriting the narration: it
  //    returns ranges, never text, so whatever it answers the words are the
  //    source's. Cuts land only where a speaker could stop.
  {
    const prose = 'She reaches the door, but it is already locked. He says nothing.'
    const segs = splitIntoSegments(prose)

    // Contiguous slices: concatenating every segment reproduces the input exactly.
    assert.equal(segs.join(''), prose, 'segments must tile the source with nothing lost or added')
    assert.ok(segs.length > 1, 'a sentence with a comma and a joining word must offer cut points')

    // Cuts sit at sentence ends / commas / before joining words — never mid-phrase.
    for (const seg of segs.slice(1)) {
      assert.ok(/^[A-Za-z]/.test(seg.trim()), `segment must start at a word: ${JSON.stringify(seg)}`)
    }

    // Any range returns the source's own words.
    assert.equal(joinSegments(segs, 1, segs.length), prose)
    assert.ok(prose.includes(joinSegments(segs, 2, 2)), 'a single-segment range is verbatim source')

    // Out-of-range, inverted and zero ranges are inert rather than throwing.
    assert.equal(joinSegments(segs, 0, 0), '')
    assert.equal(joinSegments(segs, 3, 1), '')
    assert.equal(joinSegments(segs, 1, 999), prose, 'an over-long range clamps to what exists')
    assert.equal(joinSegments([], 1, 1), '')
  }

  // Overlapping tag ranges are what made the finished video speak the same
  // sentences twice; the clamp is the only thing standing between the model's
  // answer and TTS.
  {
    const overlapping = [
      { panel_id: 2, from: 3, to: 6 },
      { panel_id: 1, from: 1, to: 4 },
      { panel_id: 3, from: 5, to: 9 },
    ]
    const fixed = clampToDisjointRanges(overlapping)
    assert.deepEqual(
      fixed,
      [
        { panel_id: 1, from: 1, to: 4 },
        { panel_id: 2, from: 5, to: 6 },
        { panel_id: 3, from: 7, to: 9 },
      ],
      'ranges must come back in panel order, disjoint, never re-using a segment',
    )

    // A panel fully swallowed by an earlier range, and an explicit 0/0 cut,
    // both drop out rather than repeating or emitting empty text.
    assert.deepEqual(
      clampToDisjointRanges([
        { panel_id: 1, from: 1, to: 5 },
        { panel_id: 2, from: 2, to: 4 },
        { panel_id: 3, from: 0, to: 0 },
        { panel_id: 4, from: 6, to: 6 },
      ]),
      [
        { panel_id: 1, from: 1, to: 5 },
        { panel_id: 4, from: 6, to: 6 },
      ],
    )

    // Every segment a clamped set covers is covered exactly once.
    const segs = splitIntoSegments('One thing happens, then another, and a third, before the end.')
    const texts = clampToDisjointRanges([
      { panel_id: 1, from: 1, to: 2 },
      { panel_id: 2, from: 2, to: 3 },
      { panel_id: 3, from: 3, to: segs.length },
    ]).map((c) => joinSegments(segs, c.from!, c.to!))
    assert.equal(new Set(texts).size, texts.length, 'no two panels may end up with the same text')
  }

  // A segment tag leaves between two ranges was never spoken: the ch17 "everything, rock, blade, | One gem…"
  // splice. Gaps join the panel before them, and the edges stretch to the first and last segment.
  {
    assert.deepEqual(
      coverAllSegments(
        [
          { panel_id: 1, from: 2, to: 3 },
          { panel_id: 4, from: 6, to: 7 },
        ],
        9,
      ),
      [
        { panel_id: 1, from: 1, to: 5 },
        { panel_id: 4, from: 6, to: 9 },
      ],
    )
    assert.deepEqual(coverAllSegments([], 5), [], 'nothing assigned stays nothing — no panel is invented')
    const segs = splitIntoSegments('He raises his hand, and the ground tears loose, rock, blade, monster. One gem goes dark.')
    const spoken = coverAllSegments(
      clampToDisjointRanges([
        { panel_id: 1, from: 1, to: 1 },
        { panel_id: 2, from: segs.length, to: segs.length },
      ]),
      segs.length,
    )
      .map((c) => joinSegments(segs, c.from!, c.to!))
      .join(' ')
    assert.equal(spoken, segs.join('').trim().replace(/\s+/g, ' '), 'every word narrate wrote is spoken, once')
  }

  // A batch restarting on the line the previous batch ended with is said twice in the video.
  {
    const prior = ['That place is the nation of fighters. The desert colony.']
    assert.equal(dropRepeatedOpening('The desert colony. A cave mouth in the canyon.', prior), 'A cave mouth in the canyon.')
    assert.equal(dropRepeatedOpening('the Desert colony! A cave mouth.', prior), 'A cave mouth.', 'case and punctuation aside')
    assert.equal(dropRepeatedOpening('A cave mouth. The desert colony.', prior), 'A cave mouth. The desert colony.', 'only the opening')
    assert.equal(dropRepeatedOpening('No. She walks.', ['He asks. No.']), 'No. She walks.', 'a short echo is left alone')
    assert.equal(dropRepeatedOpening('Fresh start.', []), 'Fresh start.')
  }

  console.log('graph.check.ts: all assertions passed')
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})

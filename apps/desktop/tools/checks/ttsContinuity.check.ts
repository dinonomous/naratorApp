import assert from 'node:assert/strict'
import {
  CONTEXT_CHARS,
  STITCH_MAX_AGE_MS,
  head,
  pieceContext,
  speechContext,
  stitchFields,
  tail,
  type ChapterLine,
} from '../../main/features/tts/continuity'

// Which neighbours a panel's ElevenLabs line is voiced against (plan 35): request ids first, text as the fallback.
const NOW = 10 * STITCH_MAX_AGE_MS
const line = (panelId: number, spoken: string, requestIds: string[] = [], voicedAtMs: number | null = NOW - 1000): ChapterLine => ({
  panelId,
  spoken,
  requestIds,
  voicedAtMs: requestIds.length ? voicedAtMs : null,
})

// First voicing of a chapter, in order: the one before has an id, the one after has nothing yet.
const first = speechContext([line(1, 'One.', ['a']), line(2, 'Two.'), line(3, 'Three.')], 2, NOW)!
assert.deepEqual(first, { previousIds: ['a'], nextIds: [], previousText: 'One.', nextText: 'Three.' })
// What is sent: ids where there are any, the text where there are none. Never both on one side.
assert.deepEqual(stitchFields(first, true), { previous_request_ids: ['a'], next_text: 'Three.' })
// eleven_v3 takes no ids ("Request stitching is not available"): both sides go as text.
assert.deepEqual(stitchFields(first, false), { previous_text: 'One.', next_text: 'Three.' })

// Up to 3 ids per side, nearest last before and nearest first after.
assert.deepEqual(
  speechContext(
    [line(1, 'A.', ['a']), line(2, 'B.', ['b']), line(3, 'C.', ['c1', 'c2']), line(4, 'Me.'), line(5, 'E.', ['e']), line(6, 'F.', ['f'])],
    4,
    NOW,
  ),
  { previousIds: ['b', 'c1', 'c2'], nextIds: ['e', 'f'], previousText: 'B. C.', nextText: 'E. F.' },
)

// A run of ids stops at a neighbour without usable ones: an id never skips over a line it wasn't next to.
assert.deepEqual(speechContext([line(1, 'A.', ['a']), line(2, 'B.'), line(3, 'Me.')], 3, NOW), {
  previousIds: [],
  nextIds: [],
  previousText: 'A. B.',
})

// Ids older than two hours are refused by the vendor, so that side falls back to text.
assert.deepEqual(speechContext([line(1, 'Old.', ['a'], NOW - STITCH_MAX_AGE_MS), line(2, 'Me.')], 2, NOW), {
  previousIds: [],
  nextIds: [],
  previousText: 'Old.',
})

// While the TTS stage re-voices the whole chapter, the audio after is about to be replaced: text, not its ids.
assert.deepEqual(speechContext([line(1, 'Me.'), line(2, 'Next.', ['n'])], 1, NOW, { stitchAfter: false }), {
  previousIds: [],
  nextIds: [],
  nextText: 'Next.',
})

// Silent panels are not context; a panel that isn't in the chapter gets none.
assert.deepEqual(speechContext([line(1, 'A.', ['a']), line(2, '  '), line(3, 'Me.')], 3, NOW), {
  previousIds: ['a'],
  nextIds: [],
  previousText: 'A.',
})
assert.equal(speechContext([line(1, 'A.')], 9, NOW), undefined)
// The first and last lines of a chapter have no side to fill.
assert.deepEqual(speechContext([line(1, 'Me.')], 1, NOW), { previousIds: [], nextIds: [] })
assert.deepEqual(stitchFields({ previousIds: [], nextIds: [] }, true), {})

// Text context is cut to CONTEXT_CHARS on a word, from the near end.
const long = Array(200).fill('word').join(' ')
const t = tail(long, CONTEXT_CHARS)
assert.ok(t.length <= CONTEXT_CHARS && t.startsWith('word') && long.endsWith(t))
const h = head(long, CONTEXT_CHARS)
assert.ok(h.length <= CONTEXT_CHARS && h.endsWith('word') && long.startsWith(h))
assert.equal(tail('short', CONTEXT_CHARS), 'short')

// A line split in pieces: piece 0 faces the line before, the last piece the line after, and the pieces in between
// stitch to each other.
const ctx = { previousIds: ['p'], nextIds: ['n'], previousText: 'Before.', nextText: 'After.' }
const pieces = ['First piece.', 'Second piece.', 'Third piece.']
assert.deepEqual(pieceContext(ctx, 0, pieces, []), { previousIds: ['p'], nextIds: [], previousText: 'Before.', nextText: 'Second piece.' })
assert.deepEqual(pieceContext(ctx, 1, pieces, ['x']), {
  previousIds: ['p', 'x'],
  nextIds: [],
  previousText: 'First piece.',
  nextText: 'Third piece.',
})
assert.deepEqual(pieceContext(ctx, 2, pieces, ['x', 'y']), {
  previousIds: ['p', 'x', 'y'],
  nextIds: ['n'],
  previousText: 'Second piece.',
  nextText: 'After.',
})
// A piece whose predecessor came back without an id hears that piece's text.
assert.deepEqual(stitchFields(pieceContext(ctx, 1, pieces, [null]), true), { previous_text: 'First piece.', next_text: 'Third piece.' })
// A one-off line (preview, outro) has no context of its own.
assert.deepEqual(pieceContext(undefined, 0, ['Only.'], []), { previousIds: [], nextIds: [], previousText: undefined, nextText: undefined })

console.log('ttsContinuity.check: ok')

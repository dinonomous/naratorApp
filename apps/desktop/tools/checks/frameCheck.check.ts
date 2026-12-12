import assert from 'node:assert/strict'
import { frameAction, needsFrameCheck } from '../../main/features/cast/frameCheckPlan'
import { frame, type FrameDebug, type FramingConfig } from '../../main/features/cast/framing'

// Plan 37 B2, the pure parts: when a frame is asked about, what an answer does, and that framing.ts's candidate list
// agrees with the frame it returns (so a letter means the same in the app and in eval:framing).
const opts = { scoreGap: 0.05, cutTol: 0.05 }
const cand = (score: number, f: [number, number, number, number]) => ({ score, frame: f })
const none = { faces: [], bubbles: [] }

{
  const clear = [cand(1.0, [0, 0, 160, 90]), cand(0.5, [100, 0, 260, 90])]
  assert.equal(needsFrameCheck(clear, none, opts), false, 'a clear winner with nothing cut is not asked')
  assert.equal(needsFrameCheck([cand(1.0, [0, 0, 160, 90]), cand(0.97, [100, 0, 260, 90])], none, opts), true, 'top two close')
  assert.equal(needsFrameCheck([cand(1.0, [0, 0, 160, 90])], none, opts), false, 'one candidate: nothing to choose')
  assert.equal(needsFrameCheck([], none, opts), false, 'no candidates (text window, no scan): not asked')
  // A bubble half inside the winner is cut; one wholly inside, wholly outside, or grazed by under 5% is not.
  const bubble = (x1: number, x2: number) => ({ x1, y1: 10, x2, y2: 40 })
  assert.equal(needsFrameCheck(clear, { faces: [], bubbles: [bubble(140, 180)] }, opts), true, 'bubble cut by the winner')
  assert.equal(needsFrameCheck(clear, { faces: [], bubbles: [bubble(20, 60)] }, opts), false, 'bubble wholly inside')
  assert.equal(needsFrameCheck(clear, { faces: [], bubbles: [bubble(170, 200)] }, opts), false, 'bubble wholly outside')
  assert.equal(needsFrameCheck(clear, { faces: [], bubbles: [bubble(159, 200)] }, opts), false, 'a sliver under the tolerance')
  assert.equal(needsFrameCheck(clear, { faces: [{ x1: 150, y1: 10, x2: 190, y2: 50 }], bubbles: [] }, opts), true, 'face cut by the winner')
}

{
  const frames: [number, number, number, number][] = [
    [0, 0, 160, 90],
    [100, 0, 260, 90],
  ]
  const size = { width: 300, height: 200 }
  assert.deepEqual(frameAction('B', frames, size), { kind: 'apply', frame: frames[1] })
  assert.deepEqual(frameAction('D', frames, size), { kind: 'apply', frame: [0, 0, 300, 200] }, 'D is the whole panel')
  assert.deepEqual(frameAction('none', frames, size), { kind: 'flag' })
  assert.deepEqual(frameAction('C', frames, size), { kind: 'keep' }, 'a letter with no candidate changes nothing')
}

{
  // The rule's own scan on a synthetic panel: candidates come best first, are distinct, and the first is the frame returned.
  const cfg: FramingConfig = {
    marginStd: 6,
    frameBand: 0.04,
    lineFrac: 0.9,
    lineTol: 12,
    lineThick: 0.012,
    cell: 16,
    minScale: 0.7,
    sizeSteps: 10,
    posStep: 0.05,
    wContent: 1,
    w169: 0.2,
    textOnlyFrac: 0.1,
    maxInBubble: 0.5,
    wFace: 0.25,
    wBubble: 0.5,
    wBlank: 0.8,
    blankThresh: 8,
    keepMin: 0,
    minFacePx: 32,
  }
  const W = 480
  const H = 640
  const gray = new Uint8Array(W * H)
  let s = 7
  for (let i = 0; i < gray.length; i++) gray[i] = ((s = (s * 1103515245 + 12345) >>> 0) >>> 16) & 255
  const input = { width: W, height: H, gray, faces: [], bubbles: [{ x1: 40, y1: 40, x2: 160, y2: 120 }] }
  const debug: FrameDebug = { collect: { n: 3, distinct: 0.7 } }
  const winner = frame(input, cfg, debug)
  assert.ok(debug.candidates && debug.candidates.length >= 2, 'a busy panel has runners-up')
  assert.deepEqual(debug.candidates[0].frame, winner, 'candidate A is the frame frame() returns')
  const scores = debug.candidates.map((c) => c.score)
  assert.deepEqual(
    [...scores].sort((a, b) => b - a),
    scores,
    'best first',
  )
  assert.deepEqual(frame(input, cfg), winner, 'collecting changes nothing about the result')
}

console.log('frameCheck.check.ts: all assertions passed')

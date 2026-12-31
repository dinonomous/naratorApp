import assert from 'node:assert/strict'
import { cleanGapLines, GAP_TEXT, uncoveredBands } from '../../main/features/chunking/gapText'

// 1. Only gaps strictly between the first and last panel are scanned (cover/credits outside are ignored).
{
  const boxes = [
    { x1: 0, y1: 100, x2: 800, y2: 300 },
    { x1: 0, y1: 250, x2: 800, y2: 500 },
    { x1: 0, y1: 700, x2: 800, y2: 900 },
  ]
  assert.deepEqual(uncoveredBands(boxes, 800, 1000), [{ left: 0, width: 800, top: 500, height: 200 }])
  assert.deepEqual(uncoveredBands([], 800, 1000), [], 'no panels, nothing to scan')
  assert.deepEqual(uncoveredBands([{ x1: 0, y1: 100, x2: 800, y2: 500 }], 800, 1000), [], 'one panel, no gaps')
  assert.deepEqual(
    uncoveredBands(
      [
        { x1: 0, y1: 0, x2: 800, y2: 100 },
        { x1: 0, y1: 110, x2: 800, y2: 200 },
      ],
      800,
      500,
    ),
    [],
    'too-short gap is skipped',
  )
}

// 2. A long gutter becomes overlapping bands that cover it end to end.
{
  const cfg = { ...GAP_TEXT, bandHeight: 200, bandOverlap: 50, minGapHeight: 10 }
  const bands = uncoveredBands(
    [
      { x1: 0, y1: 0, x2: 800, y2: 10 },
      { x1: 0, y1: 460, x2: 800, y2: 500 },
    ],
    800,
    500,
    cfg,
  )
  assert.deepEqual(bands, [
    { left: 0, width: 800, top: 10, height: 200 },
    { left: 0, width: 800, top: 160, height: 200 },
    { left: 0, width: 800, top: 310, height: 150 },
  ])
}

// 4. Staggered side-by-side panels expose the shorter column's gap.
{
  const bands = uncoveredBands(
    [
      { x1: 0, y1: 100, x2: 400, y2: 800 },
      { x1: 400, y1: 100, x2: 800, y2: 500 },
    ],
    800,
    1000,
  )
  assert.deepEqual(bands, [{ left: 400, width: 400, top: 500, height: 300 }])
}

// 5. A full-width gutter across two columns merges back into one band.
{
  const bands = uncoveredBands(
    [
      { x1: 0, y1: 100, x2: 400, y2: 300 },
      { x1: 400, y1: 100, x2: 800, y2: 300 },
      { x1: 0, y1: 500, x2: 400, y2: 700 },
      { x1: 400, y1: 500, x2: 800, y2: 700 },
    ],
    800,
    800,
  )
  assert.deepEqual(bands, [{ left: 0, width: 800, top: 300, height: 200 }])
}

// 6. A narrow (under minSide) inter-column gutter and a 1px y-edge mismatch still yield one full-width band.
{
  const narrow = uncoveredBands(
    [
      { x1: 0, y1: 100, x2: 390, y2: 300 },
      { x1: 409, y1: 100, x2: 800, y2: 300 },
      { x1: 0, y1: 500, x2: 390, y2: 700 },
      { x1: 409, y1: 500, x2: 800, y2: 700 },
    ],
    800,
    800,
  )
  assert.deepEqual(narrow, [{ left: 0, width: 800, top: 300, height: 200 }])

  const misaligned = uncoveredBands(
    [
      { x1: 0, y1: 100, x2: 400, y2: 300 },
      { x1: 400, y1: 100, x2: 800, y2: 301 },
      { x1: 0, y1: 500, x2: 400, y2: 700 },
      { x1: 400, y1: 500, x2: 800, y2: 700 },
    ],
    800,
    800,
  )
  assert.deepEqual(misaligned, [{ left: 0, width: 800, top: 300, height: 200 }])
}

// 7. Staggered column gaps keep both full spans, plus their shared full-width overlap.
{
  const bands = uncoveredBands(
    [
      { x1: 0, y1: 100, x2: 400, y2: 300 },
      { x1: 0, y1: 600, x2: 400, y2: 1000 },
      { x1: 400, y1: 400, x2: 800, y2: 1000 },
    ],
    800,
    1000,
  )
  assert.deepEqual(bands, [
    { left: 400, width: 400, top: 100, height: 300 },
    { left: 0, width: 800, top: 300, height: 100 },
    { left: 0, width: 400, top: 300, height: 300 },
  ])
  // The right column's continuous gap stays one band, so a line at y=290..340 is not cut at y=300.
  assert.ok(bands.some((b) => b.left === 400 && b.top <= 290 && b.top + b.height >= 340))
}

// 3. Confident, non-speck lines survive; duplicates from overlapping bands collapse to one box.
{
  const cfg = { ...GAP_TEXT, minSide: 20, minConfidence: 0.9, minAlnum: 2 }
  const lines = [
    { box: { x1: 50, y1: 100, x2: 250, y2: 140 }, text: 'BUT THEN', confidence: 0.95 },
    { box: { x1: 51, y1: 99, x2: 252, y2: 141 }, text: 'BUT THEN', confidence: 0.97 },
    { box: { x1: 50, y1: 200, x2: 250, y2: 240 }, text: '...', confidence: 0.99 },
    { box: { x1: 50, y1: 300, x2: 250, y2: 340 }, text: 'maybe', confidence: 0.5 },
    { box: { x1: 50, y1: 400, x2: 250, y2: 405 }, text: 'too short', confidence: 0.99 },
    { box: { x1: -10, y1: 500, x2: 900, y2: 540 }, text: 'clamped', confidence: 0.92 },
  ]
  assert.deepEqual(cleanGapLines(lines, 800, 1000, cfg), [
    { x1: 51, y1: 99, x2: 252, y2: 141 },
    { x1: 0, y1: 500, x2: 800, y2: 540 },
  ])
}

console.log('gapText.check: ok')

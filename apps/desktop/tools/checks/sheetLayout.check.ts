// V1(c): the vision sheet's grid. Best-fit columns, caller-aware edge cap, density grouping, label bands fixed,
// non-overlap, and a real composite matches the geometry's size.
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {
  SHEET_BAND,
  SHEET_GUTTER,
  SHEET_MAX_EDGE,
  SHEET_MAX_EDGE_AGENT,
  sheetDensityGroups,
  sheetGeometry,
  type SheetCellInput,
} from '../../main/shared/media/sheetLayout'
import { composeSheet } from '../../main/features/vision/sheet'

const cells = (n: number, w = 768, h = 1288): SheetCellInput[] =>
  Array.from({ length: n }, (_, i) => ({ label: `P${i + 1}`, width: w, height: h }))

// Six typical panels at the API cap: best-fit 3 columns x 2 rows at scale 1.
const g6 = sheetGeometry(cells(6))
assert.equal(g6.cells.length, 6)
assert.equal(g6.scale, 1)
assert.equal(g6.cols, 3)
assert.equal(g6.rows, 2)
assert.ok(g6.width <= SHEET_MAX_EDGE && g6.height <= SHEET_MAX_EDGE)
assert.deepEqual(
  g6.cells.map((c) => [c.x > SHEET_GUTTER, c.y > SHEET_GUTTER]),
  [
    [false, false],
    [true, false],
    [true, false],
    [false, true],
    [true, true],
    [true, true],
  ],
  'reading order: left to right, then top to bottom',
)

// Agent/MCP requests keep the 2000px many-image cap: 6 panels then shrink (density grouping splits them).
const g6Agent = sheetGeometry(cells(6), { maxEdge: SHEET_MAX_EDGE_AGENT })
assert.ok(Math.max(g6Agent.width, g6Agent.height) <= SHEET_MAX_EDGE_AGENT)
assert.ok(g6Agent.height > SHEET_MAX_EDGE_AGENT - 4, `agent height ${g6Agent.height}`)
assert.ok(g6Agent.scale < 0.8, `agent scale ${g6Agent.scale}`)

// 7 cells: best-fit is 4 columns x 2 rows, not the old 3x3.
const g7 = sheetGeometry(cells(7))
assert.equal(g7.cells.length, 7)
assert.equal(new Set(g7.cells.map((c) => c.y)).size, 2)
assert.equal(g7.cols, 4)
assert.ok(Math.max(g7.width, g7.height) <= SHEET_MAX_EDGE)

// Short panels are not enlarged; a lone panel is one column.
const small = sheetGeometry(cells(2, 300, 200))
assert.equal(small.scale, 1)
assert.equal(small.cols, 2)
assert.equal(small.cells[0].art.width, 300)
assert.equal(sheetGeometry(cells(1)).cells.length, 1)

// No overlap, art inside its cell, the band untouched by the shrink.
for (const g of [g6, g6Agent, g7, small]) {
  for (const c of g.cells) {
    assert.ok(c.art.y === c.y + g.band)
    assert.equal(g.band, SHEET_BAND)
    assert.ok(c.art.x >= c.x && c.art.x + c.art.width <= c.x + c.bandWidth)
    assert.ok(c.art.x + c.art.width <= g.width && c.art.y + c.art.height <= g.height)
  }
  for (const a of g.cells)
    for (const b of g.cells)
      if (a !== b)
        assert.ok(
          a.x + a.bandWidth <= b.x || b.x + b.bandWidth <= a.x || a.y + g.band + a.art.height <= b.y || b.y + g.band + b.art.height <= a.y,
          `${a.label}/${b.label} overlap`,
        )
}

// Density grouping: typical panels stay 6-up at 3072; the 2000px agent cap falls back to 3-panel sheets at 0.85.
assert.deepEqual(sheetDensityGroups(cells(12)), [6, 6])
assert.deepEqual(sheetDensityGroups(cells(12), { maxEdge: SHEET_MAX_EDGE_AGENT }), [3, 3, 3, 3])
assert.deepEqual(
  sheetDensityGroups(Array.from({ length: 8 }, (_, i) => ({ label: `P${i + 1}`, width: 768, height: 2200 }))),
  [4, 4],
  'very tall panels fall back to 4-panel sheets',
)
// 6 panels at 768x1711 fit 0.88: group 6 at floor 0.85, split 4+2 at 0.90.
const nearFloor = cells(6, 768, 1711)
assert.deepEqual(sheetDensityGroups(cells(4), { maxPanels: 2 }), [2, 2], 'a lower batch setting caps sheet cells too')
assert.deepEqual(sheetDensityGroups(nearFloor, { minScale: 0.85 }), [6])
assert.deepEqual(sheetDensityGroups(nearFloor, { minScale: 0.9 }), [4, 2])
// Mixed ch95-like sizes: 4-panel sheet + 2-panel fallback.
assert.deepEqual(
  sheetDensityGroups([
    { label: 'P1', width: 768, height: 2478 },
    { label: 'P2', width: 768, height: 777 },
    { label: 'P3', width: 565, height: 1858 },
    { label: 'P4', width: 768, height: 1103 },
    { label: 'P5', width: 462, height: 1398 },
    { label: 'P6', width: 768, height: 1091 },
  ]),
  [4, 2],
)

// Mixed sizes: a wide cell and a very tall one still respect the cap.
const mixed = sheetGeometry([
  { label: 'CTX', width: 768, height: 300 },
  { label: 'P1', width: 600, height: 4000 },
  { label: 'P2', width: 768, height: 900 },
])
assert.ok(Math.max(mixed.width, mixed.height) <= SHEET_MAX_EDGE)
assert.deepEqual(
  sheetDensityGroups([
    { label: 'P1', width: 2000, height: 2000 },
    { label: 'P2', width: 2000, height: 2000 },
  ]),
  [1, 1],
  'the final panels split when a two-panel sheet would drop below the legibility floor',
)
assert.equal(SHEET_GUTTER, 4)

async function main() {
  const jpeg = (w: number, h: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: '#ccc' } })
      .jpeg()
      .toBuffer()
  const panels = await Promise.all(cells(7).map(async (c) => ({ ...c, jpeg: await jpeg(c.width, c.height) })))
  const { dataUrl, geometry } = await composeSheet(panels)
  const meta = await sharp(Buffer.from(dataUrl.split(',')[1], 'base64')).metadata()
  assert.equal(meta.width, geometry.width)
  assert.equal(meta.height, geometry.height)
  console.log(`sheetLayout.check: ok (6 panels -> ${g6.width}x${g6.height}, 7 -> ${g7.width}x${g7.height})`)
}
main()

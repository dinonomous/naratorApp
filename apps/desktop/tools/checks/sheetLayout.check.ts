// V1(c): the vision sheet's grid. Cells read in order, nothing overlaps, the long edge honours the cap, the
// label bands stay full size however far the art shrinks, and a real composite comes out at the geometry's size.
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { sheetGeometry, SHEET_BAND, SHEET_GUTTER, SHEET_MAX_EDGE, type SheetCellInput } from '../../main/shared/media/sheetLayout'
import { composeSheet } from '../../main/features/vision/sheet'

const cells = (n: number, w = 768, h = 1288): SheetCellInput[] =>
  Array.from({ length: n }, (_, i) => ({ label: `P${i + 1}`, width: w, height: h }))

// The typical batch: six 768x1288 panels -> 2 columns x 3 rows, capped at 2000 tall.
const g6 = sheetGeometry(cells(6))
assert.equal(g6.cells.length, 6)
assert.ok(g6.height <= SHEET_MAX_EDGE && g6.height > SHEET_MAX_EDGE - 4, `height ${g6.height}`)
assert.ok(g6.width <= SHEET_MAX_EDGE)
assert.deepEqual(
  g6.cells.map((c) => [c.x > SHEET_GUTTER, c.y > SHEET_GUTTER]),
  [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
    [false, true],
    [true, true],
  ].map((_, i) => [i % 2 === 1, i >= 2]),
  'reading order: left to right, then top to bottom',
)
assert.ok(g6.scale > 0.45 && g6.scale < 0.5, `scale ${g6.scale}`)

// With the context panel: 7 cells go to 3 columns, so it is still 3 rows and the same scale.
const g7 = sheetGeometry(cells(7))
assert.equal(new Set(g7.cells.map((c) => c.y)).size, 3)
assert.ok(Math.abs(g7.scale - g6.scale) < 0.01)
assert.ok(Math.max(g7.width, g7.height) <= SHEET_MAX_EDGE)

// Short panels are not enlarged; a lone panel is one column.
const small = sheetGeometry(cells(2, 300, 200))
assert.equal(small.scale, 1)
assert.equal(small.cells[0].art.width, 300)
assert.equal(sheetGeometry(cells(1)).cells.length, 1)

// No overlap, art inside its cell, the band untouched by the shrink.
for (const g of [g6, g7, small]) {
  for (const c of g.cells) {
    assert.ok(c.art.y === c.y + SHEET_BAND)
    assert.ok(c.art.x >= c.x && c.art.x + c.art.width <= c.x + c.bandWidth)
    assert.ok(c.art.x + c.art.width <= g.width && c.art.y + c.art.height <= g.height)
  }
  for (const a of g.cells)
    for (const b of g.cells)
      if (a !== b)
        assert.ok(
          a.x + a.bandWidth <= b.x ||
            b.x + b.bandWidth <= a.x ||
            a.y + SHEET_BAND + a.art.height <= b.y ||
            b.y + SHEET_BAND + b.art.height <= a.y,
          `${a.label}/${b.label} overlap`,
        )
}

// Mixed sizes: a wide cell and a very tall one still respect the cap.
const mixed = sheetGeometry([
  { label: 'CTX', width: 768, height: 300 },
  { label: 'P1', width: 600, height: 4000 },
  { label: 'P2', width: 768, height: 900 },
])
assert.ok(Math.max(mixed.width, mixed.height) <= SHEET_MAX_EDGE)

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

// V1: a tall panel is folded into two columns, never shrunk, so a harness's long-edge cap does not cost the bubble tails.
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { foldLayout, FOLD_GUTTER, MCP_MAX_EDGE } from '../../main/shared/media/imageFold'
import { fitMcpImages } from '../../main/mcp/fitImages'

assert.deepEqual(foldLayout(768, 2000), { kind: 'keep' }, 'at the cap stays')
assert.deepEqual(foldLayout(768, 2505), { kind: 'fold', width: 2 * 768 + FOLD_GUTTER, height: 1253, halfHeight: 1253 })
assert.deepEqual(foldLayout(768, 4000), { kind: 'fold', width: 1552, height: 2000, halfHeight: 2000 }, 'halves exactly at the cap fold')
assert.equal(foldLayout(768, 4001).kind, 'scale', 'a half over the cap is scaled instead')
assert.deepEqual(foldLayout(1100, 2500), { kind: 'scale', width: 880, height: 2000 }, 'two columns would be over the cap')
assert.deepEqual(foldLayout(3000, 1000), { kind: 'scale', width: 2000, height: 667 }, 'wide: scaled')
for (const [w, h] of [
  [768, 2505],
  [768, 6144],
  [1100, 2500],
  [3000, 1000],
  [500, 5000],
] as const) {
  const l = foldLayout(w, h)
  if (l.kind !== 'keep') assert.ok(Math.max(l.width, l.height) <= MCP_MAX_EDGE, `${w}x${h} -> ${l.width}x${l.height}`)
}

async function main() {
  const png = (w: number, h: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: '#888' } })
      .png()
      .toBuffer()
  const block = async (w: number, h: number) => ({
    type: 'image' as const,
    mimeType: 'image/png',
    data: (await png(w, h)).toString('base64'),
  })
  const size = async (b: { data: string }) => sharp(Buffer.from(b.data, 'base64')).metadata()
  const label = { type: 'text' as const, text: '--- Panel 1 ---' }

  const small = await block(768, 1200)
  assert.deepEqual(await fitMcpImages([label, small]), [label, small], 'under the cap: untouched')
  const [l, img, note] = await fitMcpImages([label, await block(768, 2505)])
  assert.equal(l, label)
  assert.equal(img.type === 'image' && (await size(img)).width, 1552)
  assert.equal(img.type === 'image' && (await size(img)).height, 1253)
  assert.ok(note.type === 'text' && /LEFT column first/.test(note.text), 'the fold is explained right after the image')
  const out = await fitMcpImages([await block(1100, 2500)])
  assert.equal(out.length, 1, 'a scaled image needs no note')
  console.log('imageFold.check OK')
}
void main()

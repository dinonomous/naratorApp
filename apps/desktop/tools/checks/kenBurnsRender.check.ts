/**
 * The export's foreground layer is a panel on a blurred drop shadow. sharp keeps only the LAST .composite() call in
 * a pipeline, so a shadow composited first and the panel second silently drops the shadow, and nothing else in the
 * checks notices because scene.check compares numbers, not pixels. This renders one real layer and looks at it.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { renderKenBurnsLayers } from '../../main/features/video/kenBurnsRender'
import { buildScene } from '../../main/features/video/scene'

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kenburns-check-'))
  try {
    const [w, h] = [800, 600]
    const image = { data: Buffer.alloc(w * h * 3, 200), width: w, height: h, channels: 3 }
    const scene = buildScene(w, h, {
      duration: 5,
      emotion: 'neutral',
      direction: 'left-right',
      zoomDirection: 'in',
      crossfadeDur: 0,
      effect: 'auto',
    })
    const { panel } = scene
    assert.ok(panel.shadow.alpha > 0 && panel.shadow.pad > 0, 'a card panel has a shadow to draw')

    const fg = path.join(dir, 'fg.tiff')
    await renderKenBurnsLayers(image, scene, path.join(dir, 'bg.tiff'), fg)
    const { data, info } = await sharp(fg).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    assert.equal(info.width, panel.layer.width)
    assert.equal(info.height, panel.layer.height)
    const alpha = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]
    const cx = Math.trunc(info.width / 2)

    assert.equal(alpha(cx, Math.trunc(info.height / 2)), 255, 'the panel itself is opaque')
    // Just below the panel, inside the padding: only the shadow can be here.
    const below = alpha(cx, panel.shadow.pad + panel.content.height + 1)
    assert.ok(below > 10, `the shadow shows under the panel (alpha ${below}, was 0 when it was dropped)`)
    assert.ok(below < 255, 'and it is translucent')
    // The shadow is offset downward, so it is heavier under the panel than above it.
    const above = alpha(cx, panel.shadow.pad - 2)
    assert.ok(below > above, `offset shadow is heavier below (${below}) than above (${above})`)
    // The far corner of the padding is the faintest part.
    assert.ok(alpha(0, 0) < below, 'the shadow falls off toward the corner')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  console.log('kenBurnsRender.check.ts: all assertions passed')
}

main()

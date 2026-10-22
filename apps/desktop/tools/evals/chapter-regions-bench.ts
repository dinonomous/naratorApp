/** Local-only acceptance: normalize originals without a giant stitch, verify seams and run the shipped panel detector. */
import './electronStub'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { chunkerConfig } from '../../main/core/config'
import { prepareChapterStrips } from '../../main/shared/media/chapterImagePrepare'
import { chapterImageStats, openStripSource } from '../../main/shared/media/chapterImage'
import { rawInput } from '../../main/shared/media/rawImage'
import { pickPanels, type RawBox } from '../../main/shared/media/panelGeometry'
import { runPanelWindow } from '../../main/ml/panelDetect'

async function main() {
  const directory = process.argv[2]
  if (!directory) throw new Error('Pass a directory containing ordered original chapter images')
  const files = fs
    .readdirSync(directory)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort()
    .map((f) => path.join(directory, f))
  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'chapter-regions-bench-'))
  const start = performance.now()
  const prepared = await prepareChapterStrips(files, scratch)
  const importMs = performance.now() - start
  const rssAfterPrepareMiB = Math.round(process.memoryUsage().rss / 1024 / 1024)
  const source = openStripSource(prepared)
  try {
    // Stitch only a tiny seam reference, never the chapter. Every storage boundary must match exactly.
    for (let i = 1; i < prepared.strips.length; i++) {
      const prior = prepared.strips[i - 1],
        next = prepared.strips[i]
      const before = Math.min(16, prior.height),
        after = Math.min(16, next.height)
      const a = await sharp(prior.path)
        .extract({ left: 0, top: prior.height - before, width: source.width, height: before })
        .raw()
        .toBuffer()
      const b = await sharp(next.path).extract({ left: 0, top: 0, width: source.width, height: after }).raw().toBuffer()
      assert.deepEqual(
        (await source.readRegion({ left: 0, top: next.offsetY - before, width: source.width, height: before + after }))!.data,
        Buffer.concat([a, b]),
      )
    }
    const target = prepared.strips[Math.floor(prepared.strips.length / 2)]
    const region = {
      left: 0,
      top: Math.max(0, target.offsetY - 20),
      width: source.width,
      height: Math.min(4000, source.height - target.offsetY),
    }
    const t1 = performance.now()
    const cold = await source.readRegion(region)
    const coldMs = performance.now() - t1
    const t2 = performance.now()
    assert.deepEqual(await source.readRegion(region), cold)
    const warmMs = performance.now() - t2
    const session = await InferenceSession.create(path.join('resources', 'models', 'panel_detector.onnx'), {
      executionProviders: ['cpu'],
      intraOpNumThreads: 2,
    })
    const rssAfterModelMiB = Math.round(process.memoryUsage().rss / 1024 / 1024)
    const boxes: RawBox[] = []
    let windows = 0
    const detectStart = performance.now()
    try {
      for (let y = 0; y < source.height; y += chunkerConfig.yoloStride) {
        const end = Math.min(source.height, y + chunkerConfig.yoloWindowHeight)
        if (end - y < 64) break
        const window = (await source.readRegion({ left: 0, top: y, width: source.width, height: end - y }))!
        const found = await runPanelWindow(
          session,
          (data, dims) => new Tensor('float32', data, dims),
          window,
          chunkerConfig.yoloInputSize,
          chunkerConfig.yoloConf,
          0.7,
        )
        for (const b of found) {
          if (b.y2 - b.y1 < chunkerConfig.minPanelHeight) continue
          boxes.push({
            x1: Math.trunc(b.x1),
            y1: Math.trunc(b.y1 + y),
            x2: Math.trunc(b.x2),
            y2: Math.trunc(b.y2 + y),
            conf: b.conf,
            edgeClipped:
              (b.y1 <= chunkerConfig.edgeClipMargin && y > 0) ||
              (b.y2 >= window.height - chunkerConfig.edgeClipMargin && end < source.height),
          })
        }
        windows++
        if (windows % 20 === 0) console.log(`scanned ${windows} windows at y=${y}`)
        if (end === source.height) break
      }
    } finally {
      await session.release()
    }
    const panels = pickPanels(boxes)
    assert.ok(panels.length > 0)
    for (const panel of panels.slice(0, 5)) {
      const raw = (await source.readRegion({ left: panel.x1, top: panel.y1, width: panel.x2 - panel.x1, height: panel.y2 - panel.y1 }))!
      await sharp(raw.data, rawInput(raw)).resize({ width: 600, withoutEnlargement: true }).jpeg().toBuffer()
    }
    console.log(
      JSON.stringify(
        {
          originals: files.length,
          width: source.width,
          height: source.height,
          strips: prepared.strips.length,
          importMs: Math.round(importMs),
          coldCropMs: Math.round(coldMs),
          warmCropMs: Math.round(warmMs),
          windows,
          panels: panels.length,
          detectorMs: Math.round(performance.now() - detectStart),
          rssAfterPrepareMiB,
          rssAfterModelMiB,
          maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
          cache: chapterImageStats(),
        },
        null,
        2,
      ),
    )
  } finally {
    source.close()
    await prepared.cleanup()
    await fsp.rm(scratch, { recursive: true, force: true })
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

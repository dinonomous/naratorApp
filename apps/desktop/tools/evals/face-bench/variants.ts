/**
 * PREPROCESSING variants of the shipped CLIP encoder (and CLIP ViT-B/16), as bench encoders.
 *
 *   pnpm bench:variants <COPY of app.db>   -> vectors/clip-*.json, then `pnpm bench:run`
 *
 * Same decision code, only what reaches the model changes:
 *
 *  - square: `clipTensor` centre-crops a non-square face box, so a tall box loses its top and bottom (hair,
 *    chin). Here the box's SHORT side is grown to a square inside the panel instead, so nothing is cut.
 *  - refq:   a reference is stored as a 512px JPEG and embedded from that file, while a page face goes from
 *    raw pixels straight to 224. Here a reference gets its source face's own page-face vector.
 *  - mask:   CLIP reads lettering. Every facebubble `bubble` / `text_free` box inside the face crop is
 *    painted CLIP's mean colour (zero after normalization) before embedding.
 *  - b16:    the same crops through CLIP ViT-B/16 (196 patches instead of 49), when its file is in
 *    tools/eval-out/face-bench/models/clip-b16/vision_model.onnx (Xenova/clip-vit-base-patch16).
 *
 * Needs the DB and storage the bench was built from: every face is re-cut and must match its bench crop
 * pixel for pixel, or it keeps its unmodified vector (and is counted).
 */
import '../electronStub'
import fs from 'node:fs'
import path from 'node:path'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import sharp from 'sharp'
import { castConfig } from '../../../main/core/config'
import { CLIP_SIZE, clipTensor, type EmbedSource } from '../../../main/ml/clipPreprocess'
import { encodeFaceReference } from '../../../main/features/cast/faceReference'
import { cosineSim } from '../../../main/features/cast/faceVector'
import type { RawImage } from '../../../main/shared/media/rawImage'
import { defaultDbPath } from '../dbPath'
import { cropPanels, detectCached, loadStrip, openDb, panelsOf } from '../panelCrops'
import { CROPS_DIR, OUT_DIR, VECTORS_DIR, readVectors, writeVectors, type UniverseFace, type UniverseRef } from './common'

/** A reference and its source face embed this close through the two paths (measured: mean 0.978, min 0.939). */
const SAME_CROP = 0.93
/** CLIP's normalization mean as 0-255 RGB. */
const MASK_RGB = [123, 117, 104]
const B16_FILE = path.join(OUT_DIR, 'models', 'clip-b16', 'vision_model.onnx')

const db = openDb()
const STORAGE = path.join(path.dirname(defaultDbPath()), 'storage')

interface Window {
  left: number
  top: number
  width: number
  height: number
}

/** The face box with its short side grown to the long one, kept inside the panel. Panel-crop pixels. */
function squareBox([x1, y1, x2, y2]: number[], pw: number, ph: number): Window {
  const side = Math.max(x2 - x1, y2 - y1)
  const width = Math.min(side, pw)
  const height = Math.min(side, ph)
  const left = Math.max(0, Math.min(Math.round((x1 + x2) / 2 - side / 2), pw - width))
  const top = Math.max(0, Math.min(Math.round((y1 + y2) / 2 - side / 2), ph - height))
  return { left, top, width, height }
}

/** A copy of `face` with every box (panel px) painted out, or null when none touches it. */
function masked(face: RawImage, [fx1, fy1]: number[], boxes: { x1: number; y1: number; x2: number; y2: number }[]): RawImage | null {
  let data: Buffer | undefined
  for (const b of boxes) {
    const x1 = Math.max(0, Math.floor(b.x1 - fx1))
    const y1 = Math.max(0, Math.floor(b.y1 - fy1))
    const x2 = Math.min(face.width, Math.ceil(b.x2 - fx1))
    const y2 = Math.min(face.height, Math.ceil(b.y2 - fy1))
    if (x2 <= x1 || y2 <= y1) continue
    data ??= Buffer.from(face.data)
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        const i = (y * face.width + x) * face.channels
        data[i] = MASK_RGB[0]
        data[i + 1] = MASK_RGB[1]
        data[i + 2] = MASK_RGB[2]
      }
    }
  }
  return data ? { ...face, data } : null
}

/** Embeds as it goes, 16 at a time, so a chapter's decoded crops never pile up. */
function batcher(session: InferenceSession) {
  const out = new Map<string, Float32Array>()
  let keys: string[] = []
  let planes: Float32Array[] = []
  const flush = async () => {
    if (planes.length === 0) return
    const flat = new Float32Array(planes.length * planes[0].length)
    planes.forEach((p, j) => flat.set(p, j * p.length))
    const res = await session.run({ [session.inputNames[0]]: new Tensor('float32', flat, [planes.length, 3, CLIP_SIZE, CLIP_SIZE]) })
    const data = res[session.outputNames[0]].data as Float32Array
    const dim = data.length / planes.length
    keys.forEach((k, j) => out.set(k, data.slice(j * dim, (j + 1) * dim)))
    keys = []
    planes = []
  }
  return {
    async add(key: string, source: EmbedSource) {
      keys.push(key)
      planes.push(await clipTensor(source))
      if (planes.length === 16) await flush()
    },
    async done() {
      await flush()
      return out
    },
  }
}

async function main() {
  const { faces, refs } = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'candidates.json'), 'utf8')) as {
    faces: UniverseFace[]
    refs: UniverseRef[]
  }
  const benchKeys = new Set(
    (
      JSON.parse(fs.readFileSync(path.join('tools', 'evals', 'face-bench', 'bench.json'), 'utf8')) as { bench: { key: string }[] }
    ).bench.map((b) => b.key),
  )
  const shipped = readVectors(path.join(VECTORS_DIR, 'clip.json'))
  const cpu = { executionProviders: ['cpu'] }
  const b32 = await InferenceSession.create(path.join('resources', 'models', 'vision_model.onnx'), cpu)
  const b16 = fs.existsSync(B16_FILE) ? await InferenceSession.create(B16_FILE, cpu) : null
  if (!b16) console.log(`[variants] no ${B16_FILE}: skipping the b16 rows`)

  // Which face each reference was cut from: the same crop through the other path, so the nearest face of its
  // chapter by the SHIPPED vectors. Chapter 0 (unrecorded) and chapters outside the snapshot stay unmatched.
  const sourceOf = new Map<string, UniverseFace>()
  for (const ref of refs) {
    let best: UniverseFace | undefined
    let bestSim = SAME_CROP
    for (const f of faces) {
      if (f.series !== ref.series || f.chapter !== ref.chapter) continue
      const sim = cosineSim(shipped.get(ref.key)!, shipped.get(f.key)!)
      if (sim > bestSim) [best, bestSim] = [f, sim]
    }
    if (best) sourceOf.set(ref.key, best)
  }
  const isSource = new Set([...sourceOf.values()].map((f) => f.key))

  const square = batcher(b32)
  const refSquare = batcher(b32)
  const mask = batcher(b32)
  const refMask = batcher(b32)
  const plain16 = b16 && batcher(b16)
  const mask16 = b16 && batcher(b16)
  const refMask16 = b16 && batcher(b16)

  const chapterOf = db.prepare(`SELECT id FROM chapters WHERE series_slug = ? AND chapter_number = ?`)
  const byChapter = new Map<string, UniverseFace[]>()
  for (const f of faces) {
    const k = `${f.series}/${f.chapter}`
    ;(byChapter.get(k) ?? byChapter.set(k, []).get(k)!).push(f)
  }
  let moved = 0
  let maskedFaces = 0
  let maskedBench = 0
  let done = 0
  for (const chapterFaces of byChapter.values()) {
    const chapter = chapterOf.get(chapterFaces[0].series, chapterFaces[0].chapter) as { id: number } | undefined
    const wanted = new Set(chapterFaces.map((f) => f.panel))
    const rows = chapter
      ? panelsOf(db, chapter.id)
          .filter((r) => wanted.has(r.panelIndex))
          .map((r) => ({ ...r, bbox: r.bbox.map(Math.round) as typeof r.bbox }))
      : []
    const source = chapter ? await loadStrip(db, chapter.id, STORAGE) : null
    const panels = source ? await cropPanels(source, rows) : []
    const dets = await detectCached(panels, castConfig.facebubble.thresholds, castConfig.facebubble.size)
    const panelBy = new Map(panels.map((p) => [p.row.panelIndex, p.row]))

    for (const f of chapterFaces) {
      await plain16?.add(f.key, path.join(CROPS_DIR, f.crop))
      const row = panelBy.get(f.panel)
      const [x1, y1, x2, y2] = f.box
      const [bx1, by1, bx2, by2] = row?.bbox ?? [0, 0, 0, 0]
      const original = row
        ? await source!.readRegion({ left: bx1 + x1, top: by1 + y1, width: x2 - x1, height: y2 - y1 }).catch(() => null)
        : null
      const bench = await sharp(path.join(CROPS_DIR, f.crop)).removeAlpha().raw().toBuffer()
      // The panel moved since the snapshot: this face keeps its unmodified vector in every variant.
      if (!original || !original.data.equals(bench)) {
        moved++
        continue
      }
      const sq = squareBox(f.box, bx2 - bx1, by2 - by1)
      const squared = (await source!.readRegion({ ...sq, left: bx1 + sq.left, top: by1 + sq.top }))!
      await square.add(f.key, squared)
      if (isSource.has(f.key)) await refSquare.add(f.key, await encodeFaceReference(squared))

      const d = dets.get(row!.id)
      const painted = d ? masked(original, f.box, [...d.bubble, ...d.text_free]) : null
      if (painted) {
        maskedFaces++
        if (benchKeys.has(f.key)) maskedBench++
        await mask.add(f.key, painted)
        await mask16?.add(f.key, painted)
        if (isSource.has(f.key)) {
          const ref = await encodeFaceReference(painted)
          await refMask.add(f.key, ref)
          await refMask16?.add(f.key, ref)
        }
      }
    }
    source?.close()
    done += chapterFaces.length
    process.stderr.write(`\r[variants] ${done}/${faces.length} faces`)
  }
  for (const r of refs) await plain16?.add(r.key, path.join(CROPS_DIR, r.crop))

  /** `base` is every key's unmodified vector; `faceV` / `refV` replace the ones a variant changed. */
  const write = (
    name: string,
    base: Map<string, Float32Array>,
    faceV?: Map<string, Float32Array>,
    refV?: Map<string, Float32Array>,
    refq = false,
  ) => {
    const face = (f: UniverseFace) => faceV?.get(f.key) ?? base.get(f.key)!
    const out = new Map<string, Float32Array>()
    for (const f of faces) out.set(f.key, face(f))
    for (const r of refs) {
      const src = sourceOf.get(r.key)
      // No source face: the stored file is all there is, in every variant.
      if (!src) out.set(r.key, base.get(r.key)!)
      else if (refq) out.set(r.key, face(src))
      else out.set(r.key, refV?.get(src.key) ?? base.get(r.key)!)
    }
    writeVectors(path.join(VECTORS_DIR, `${name}.json`), name, out)
  }
  const squareVec = await square.done()
  write('clip-square', shipped, squareVec, await refSquare.done())
  write('clip-refq', shipped, undefined, undefined, true)
  write('clip-square-refq', shipped, squareVec, undefined, true)
  write('clip-mask', shipped, await mask.done(), await refMask.done())
  if (plain16 && mask16 && refMask16) {
    const base16 = await plain16.done()
    write('clip-b16', base16)
    write('clip-b16-mask', base16, await mask16.done(), await refMask16.done())
  }

  console.log(
    `\n[variants] faces re-cut: ${faces.length - moved}/${faces.length} (${moved} no longer match their bench crop, kept unmodified)`,
  )
  console.log(`[variants] references traced to their source face: ${sourceOf.size}/${refs.length} (the rest keep their stored-file vector)`)
  console.log(
    `[variants] faces with a bubble or free text painted out: ${maskedFaces}/${faces.length} (${maskedBench} of the ${benchKeys.size} scored)`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

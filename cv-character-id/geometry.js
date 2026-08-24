// Pure helpers: box expansion (hair matters for identity, detectors crop tight)
// and embedding comparison/matching. No I/O, no model deps — safe to unit-test
// without any ONNX model on disk.

/** Grows a face box by `margin` on each side, clamped to the image bounds. */
function expandBbox([x1, y1, x2, y2], margin, imgWidth, imgHeight) {
  const w = x2 - x1
  const h = y2 - y1
  const dx = w * margin
  const dy = h * margin
  return [
    Math.max(0, x1 - dx),
    Math.max(0, y1 - dy),
    Math.min(imgWidth, x2 + dx),
    Math.min(imgHeight, y2 + dy),
  ]
}

function cosineSim(a, b) {
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  return denom > 0 ? dot / denom : 0
}

/**
 * Mean of a set of embeddings. CLIP's image vectors are strongly anisotropic —
 * they share a large common component, so raw cosine between any two of them
 * sits in a narrow high band (measured here: 0.80-0.93 across 42 unrelated
 * faces) and mostly reports "both of these are CLIP image vectors". Subtracting
 * this mean is what makes the remaining, identity-carrying variation visible.
 * Measured effect on the median best-vs-runner-up gap: 0.027 -> 0.119, ~4x.
 */
function meanVector(vectors) {
  const mean = new Array(vectors[0].length).fill(0)
  for (const v of vectors) for (let i = 0; i < v.length; i++) mean[i] += v[i] / vectors.length
  return mean
}

/** Centres a vector on `mean` and re-normalizes it to unit length. */
function centreVector(v, mean) {
  const c = v.map((x, i) => x - mean[i])
  const n = Math.sqrt(c.reduce((s, x) => s + x * x, 0)) || 1
  return c.map((x) => x / n)
}

/**
 * Best gallery entry for `embedding`, or null if the decision isn't clean.
 *
 * Two independent rejects, and `minGap` is the one that carries the weight:
 * absolute cosine barely separates identities here, but the *gap* to the
 * runner-up does. Faces with a small gap are genuinely ambiguous to this
 * encoder — abstaining beats guessing, since a wrong name is worse than no
 * name for every downstream consumer.
 */
function matchCharacter(embedding, gallery, { threshold = -Infinity, minGap = 0 } = {}) {
  const ranked = gallery
    .map((entry) => ({ name: entry.name, score: cosineSim(embedding, entry.embedding) }))
    .sort((a, b) => b.score - a.score)

  const best = ranked[0]
  if (!best) return { name: null, score: -Infinity, runnerUp: null, gap: 0 }

  const gap = ranked.length > 1 ? best.score - ranked[1].score : Infinity
  const accepted = best.score >= threshold && gap >= minGap
  return {
    name: accepted ? best.name : null,
    score: best.score,
    runnerUp: ranked[1]?.name ?? null,
    gap,
    top3: ranked.slice(0, 3),
  }
}

/** Ultralytics-style letterbox: scale-to-fit + center pad. Ported from main/shared/media/panelGeometry.ts. */
function computeLetterbox(srcWidth, srcHeight, targetSize) {
  const scale = Math.min(targetSize / srcWidth, targetSize / srcHeight)
  const newWidth = Math.round(srcWidth * scale)
  const newHeight = Math.round(srcHeight * scale)
  const padW = targetSize - newWidth
  const padH = targetSize - newHeight
  return { scale, newWidth, newHeight, padLeft: Math.floor(padW / 2), padTop: Math.floor(padH / 2) }
}

/**
 * Decodes a YOLO-style ONNX head `[1, 5, N]` (4 box coords + 1 confidence per
 * anchor, in the letterboxed input's pixel space) into boxes in the
 * *original* image's pixel space. Ported from
 * main/shared/media/panelGeometry.ts::decodeYoloOutput — most anime face
 * detectors exported to ONNX today are ultralytics YOLO models, same head
 * shape as this app's own panel detector.
 */
function decodeYoloOutput(data, dims, letterbox, confThresh) {
  const n = dims[2]
  const boxes = []
  for (let i = 0; i < n; i++) {
    const conf = data[4 * n + i]
    if (conf <= confThresh) continue
    const cx = data[0 * n + i]
    const cy = data[1 * n + i]
    const w = data[2 * n + i]
    const h = data[3 * n + i]
    boxes.push({
      x1: (cx - w / 2 - letterbox.padLeft) / letterbox.scale,
      y1: (cy - h / 2 - letterbox.padTop) / letterbox.scale,
      x2: (cx + w / 2 - letterbox.padLeft) / letterbox.scale,
      y2: (cy + h / 2 - letterbox.padTop) / letterbox.scale,
      conf,
    })
  }
  return boxes
}

/** Greedy confidence-sorted NMS. Ported from main/shared/media/panelGeometry.ts::standardNms. */
function standardNms(boxes, iouThresh) {
  const area = (b) => (b.x2 - b.x1) * (b.y2 - b.y1)
  const iou = (a, b) => {
    const ix1 = Math.max(a.x1, b.x1)
    const iy1 = Math.max(a.y1, b.y1)
    const ix2 = Math.min(a.x2, b.x2)
    const iy2 = Math.min(a.y2, b.y2)
    const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1)
    if (inter === 0) return 0
    return inter / (area(a) + area(b) - inter)
  }
  const sorted = [...boxes].sort((a, b) => b.conf - a.conf)
  const kept = []
  for (const box of sorted) {
    if (kept.every((k) => iou(box, k) <= iouThresh)) kept.push(box)
  }
  return kept
}

module.exports = {
  expandBbox,
  cosineSim,
  meanVector,
  centreVector,
  matchCharacter,
  computeLetterbox,
  decodeYoloOutput,
  standardNms,
}

if (require.main === module) {
  const assert = require('assert')

  // expandBbox grows and clamps
  assert.deepStrictEqual(expandBbox([10, 10, 20, 20], 0.5, 100, 100), [5, 5, 25, 25])
  assert.deepStrictEqual(expandBbox([0, 0, 10, 10], 1, 100, 100), [0, 0, 20, 20]) // clamped at 0
  assert.deepStrictEqual(expandBbox([90, 90, 100, 100], 1, 100, 100), [80, 80, 100, 100]) // clamped at edge

  // cosineSim: identical vectors -> 1, orthogonal -> 0
  assert.strictEqual(cosineSim([1, 0], [1, 0]), 1)
  assert.strictEqual(cosineSim([1, 0], [0, 1]), 0)

  // matchCharacter: picks best match above threshold, else unmatched
  const gallery = [
    { name: 'davina', embedding: [1, 0] },
    { name: 'mikey', embedding: [0, 1] },
  ]
  assert.strictEqual(matchCharacter([1, 0], gallery, { threshold: 0.75 }).name, 'davina')
  assert.strictEqual(matchCharacter([1, 0], gallery, { threshold: 0.75 }).score, 1)
  assert.strictEqual(matchCharacter([0.6, 0.8], gallery, { threshold: 0.9 }).name, null) // below threshold

  // minGap: a near-tie abstains even when both scores are high
  {
    const tied = [
      { name: 'a', embedding: [1, 0] },
      { name: 'b', embedding: [0.999, 0.045] },
    ]
    const m = matchCharacter([1, 0], tied, { minGap: 0.05 })
    assert.strictEqual(m.name, null, 'near-tie should abstain')
    assert.strictEqual(m.runnerUp, 'b')
    assert.ok(m.gap < 0.05)
    assert.strictEqual(matchCharacter([1, 0], tied, { minGap: 0 }).name, 'a') // same data, gap rule off
  }

  // meanVector / centreVector: centring removes a shared component, so two
  // vectors that differ only slightly stop looking near-identical.
  {
    const vs = [[1, 0.02], [1, -0.02]]
    assert.deepStrictEqual(meanVector(vs), [1, 0])
    assert.ok(cosineSim(vs[0], vs[1]) > 0.999) // raw: indistinguishable
    const mean = meanVector(vs)
    assert.ok(cosineSim(centreVector(vs[0], mean), centreVector(vs[1], mean)) < -0.999) // centred: opposed
  }

  // computeLetterbox: fits inside target, centers padding
  assert.deepStrictEqual(computeLetterbox(200, 100, 100), {
    scale: 0.5,
    newWidth: 100,
    newHeight: 50,
    padLeft: 0,
    padTop: 25,
  })

  // decodeYoloOutput: one anchor above threshold, in letterboxed pixel space, mapped back
  {
    const dims = [1, 5, 2]
    // anchor 0: cx=50,cy=50,w=20,h=20,conf=0.9 (kept); anchor 1: conf=0.1 (dropped)
    const data = [50, 0, 50, 0, 20, 0, 20, 0, 0.9, 0.1]
    const letterbox = { scale: 1, padLeft: 0, padTop: 0 }
    const boxes = decodeYoloOutput(data, dims, letterbox, 0.5)
    assert.strictEqual(boxes.length, 1)
    assert.deepStrictEqual(boxes[0], { x1: 40, y1: 40, x2: 60, y2: 60, conf: 0.9 })
  }

  // standardNms: drops the heavily-overlapping lower-confidence box
  {
    const kept = standardNms(
      [
        { x1: 0, y1: 0, x2: 10, y2: 10, conf: 0.9 },
        { x1: 1, y1: 1, x2: 11, y2: 11, conf: 0.5 },
      ],
      0.5,
    )
    assert.strictEqual(kept.length, 1)
    assert.strictEqual(kept[0].conf, 0.9)
  }

  console.log('geometry.js self-check OK')
}

// Self-check for the CLIP embedding stage — the one thing that silently
// "works" while being wrong (bad normalization, wrong output tensor, letterbox
// bars leaking in all produce plausible-looking 512 floats).
//
//   node embedder.check.js        # needs manifest.json + resources/models/vision_model.onnx
//
// Asserts the contract, not an accuracy number: 512-d, unit norm, deterministic,
// and that a character's own reference beats every other character's. If that
// last one fails, the pipeline downstream cannot possibly work.
const assert = require('assert')
const fs = require('fs')
const sharp = require('sharp')
const config = require('./config')
const { embedFace } = require('./embedder')
const { cosineSim } = require('./geometry')

async function main() {
  const manifest = JSON.parse(fs.readFileSync(config.manifestPath, 'utf8'))
  const gallery = manifest.gallery.slice(0, 4)
  assert.ok(gallery.length >= 2, 'need at least 2 gallery entries')

  const embeddings = []
  for (const entry of gallery) {
    embeddings.push({ name: entry.name, v: await embedFace(fs.readFileSync(entry.refImage)) })
  }

  // Shape + normalization contract.
  for (const { name, v } of embeddings) {
    assert.strictEqual(v.length, 512, `${name}: expected 512-d image_embeds, got ${v.length}`)
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0))
    assert.ok(Math.abs(norm - 1) < 1e-5, `${name}: not unit norm (${norm})`)
  }

  // Deterministic: same bytes in, same vector out.
  const again = await embedFace(fs.readFileSync(gallery[0].refImage))
  assert.ok(cosineSim(again, embeddings[0].v) > 0.9999, 'not deterministic')

  // Re-encoded (PNG round-trip, slightly resized) still matches itself far more
  // than it matches anyone else — i.e. the vector tracks identity, not file bytes.
  const nudged = await sharp(fs.readFileSync(gallery[0].refImage)).resize(480, 480).png().toBuffer()
  const selfScore = cosineSim(await embedFace(nudged), embeddings[0].v)
  const others = embeddings.slice(1).map((e) => cosineSim(e.v, embeddings[0].v))
  assert.ok(
    selfScore > Math.max(...others),
    `self (${selfScore.toFixed(3)}) did not beat best other (${Math.max(...others).toFixed(3)})`,
  )

  console.log(`embedder.check.js OK — self ${selfScore.toFixed(3)}, others ${others.map((s) => s.toFixed(3)).join(' ')}`)
  // Printed, not asserted: these are what config.matchThreshold should be swept against.
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})

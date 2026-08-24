// One-time, idempotent download of the CLIP embedder straight into the repo's
// resources/models/ — the folder electron-builder already ships (extraResources)
// and main/ml/onnx.ts already resolves. No HuggingFace cache, no transformers.js,
// no download at app runtime: what lands here is what the packaged app loads.
//
//   node fetchModels.js
//
// The face detector is NOT downloadable — it's a .pt that needs a local export,
// see exportDetector.py.
const fs = require('fs')
const path = require('path')

const REPO = 'Xenova/clip-vit-base-patch32'
const DEST = path.join(__dirname, '..', 'resources', 'models')

// preprocessor_config.json isn't read at runtime (its values are inlined in
// onnxRunner.js::clipTensor) — it's kept as the checked-in provenance of those
// constants, so a future model swap can be diffed against it.
const FILES = ['onnx/vision_model.onnx', 'preprocessor_config.json']

async function download(remote) {
  const dest = path.join(DEST, path.basename(remote))
  if (fs.existsSync(dest)) {
    console.log(`have  ${path.basename(remote)} (${fs.statSync(dest).size} bytes)`)
    return
  }
  const url = `https://huggingface.co/${REPO}/resolve/main/${remote}`
  console.log(`fetch ${url}`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`)
  // Write to a temp name first so an interrupted download never looks complete.
  const tmp = `${dest}.partial`
  fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()))
  fs.renameSync(tmp, dest)
  console.log(`saved ${dest} (${fs.statSync(dest).size} bytes)`)
}

async function main() {
  fs.mkdirSync(DEST, { recursive: true })
  for (const f of FILES) await download(f)
}

if (require.main === module) main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})

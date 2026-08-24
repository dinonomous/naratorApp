// Shared ONNX preprocessing: letterbox an image buffer to a square, normalized
// [1,3,size,size] float32 tensor. Same convention main/ml/workers/yolo.worker.ts
// already uses for the panel-detection model — reused here rather than
// reinvented, so the two ONNX stages in this prototype only need a decode step.
const sharp = require('sharp')
const { InferenceSession, Tensor } = require('onnxruntime-node')
const { computeLetterbox } = require('./geometry')

const sessions = new Map()

/** One cached session per model path — cheap to call repeatedly across panels. */
function getSession(modelPath) {
  if (!sessions.has(modelPath)) {
    const fs = require('fs')
    if (!fs.existsSync(modelPath)) {
      throw new Error(`Model not found: ${modelPath}. See README.md "Models" — this file is not shipped.`)
    }
    sessions.set(modelPath, InferenceSession.create(modelPath, { executionProviders: ['cpu'] }))
  }
  return sessions.get(modelPath)
}

async function letterboxTensor(imageBuffer, size) {
  const meta = await sharp(imageBuffer).metadata()
  const letterbox = computeLetterbox(meta.width, meta.height, size)
  const { newWidth, newHeight, padLeft, padTop } = letterbox
  const padRight = size - newWidth - padLeft
  const padBottom = size - newHeight - padTop

  const { data, info } = await sharp(imageBuffer)
    .resize(newWidth, newHeight)
    .extend({ top: padTop, bottom: padBottom, left: padLeft, right: padRight, background: { r: 114, g: 114, b: 114 } })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width: W, height: H, channels: C } = info
  const chw = new Float32Array(C * H * W)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < C; c++) {
        chw[c * H * W + y * W + x] = data[(y * W + x) * C + c] / 255
      }
    }
  }
  // `scale` must survive: decodeYoloOutput divides by it to map boxes back.
  return { tensor: new Tensor('float32', chw, [1, C, H, W]), letterbox }
}

// CLIP's own preprocessing, straight out of resources/models/preprocessor_config.json.
// Deliberately NOT the letterbox above: CLIP was trained on shortest-edge resize +
// centre crop, and gray bars it never saw are just noise in the embedding.
const CLIP_SIZE = 224
const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073]
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711]

async function clipTensor(imageBuffer) {
  // fit:'cover' + centre == "resize shortest edge to 224, then centre-crop 224".
  // resample 3 in the config is bicubic.
  const { data, info } = await sharp(imageBuffer)
    .resize(CLIP_SIZE, CLIP_SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width: W, height: H, channels: C } = info
  const chw = new Float32Array(C * H * W)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < C; c++) {
        chw[c * H * W + y * W + x] = (data[(y * W + x) * C + c] / 255 - CLIP_MEAN[c]) / CLIP_STD[c]
      }
    }
  }
  return new Tensor('float32', chw, [1, C, H, W])
}

/** Runs `modelPath` on `imageBuffer` at `size`x`size` (letterboxed); returns the raw output tensor + the letterbox used to map boxes back. */
async function runOnnx(modelPath, imageBuffer, size) {
  const session = await getSession(modelPath)
  const { tensor, letterbox } = await letterboxTensor(imageBuffer, size)
  const results = await session.run({ [session.inputNames[0]]: tensor })
  const output = results[session.outputNames[0]]
  return { data: output.data, dims: output.dims, letterbox }
}

/** Runs `modelPath` on `imageBuffer` with CLIP preprocessing; returns the raw output tensor. */
async function runClip(modelPath, imageBuffer) {
  const session = await getSession(modelPath)
  const results = await session.run({ [session.inputNames[0]]: await clipTensor(imageBuffer) })
  const output = results[session.outputNames[0]]
  return { data: output.data, dims: output.dims }
}

module.exports = { runOnnx, runClip, clipTensor }

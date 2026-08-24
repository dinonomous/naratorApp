// Face embedding stage. Model: Xenova/clip-vit-base-patch32's vision tower
// (`onnx/vision_model.onnx`) — input `pixel_values` [1,3,224,224], single output
// `image_embeds` [1,512], i.e. the *projected* CLIP image embedding, which is the
// vector CLIP's own cosine similarity is defined over. Nothing else in the repo
// needs a text tower, a tokenizer, or transformers.js to get at it.
const { runClip } = require('./onnxRunner')
const config = require('./config')

/**
 * Returns the L2-normalized embedding for a face crop, as a plain array.
 * Normalizing here is redundant for cosineSim (which normalizes anyway) but makes
 * the vectors drop straight into sqlite-vec later, where distance is raw dot product.
 */
async function embedFace(faceImageBuffer) {
  const { data } = await runClip(config.embedderModelPath, faceImageBuffer)
  let norm = 0
  for (const v of data) norm += v * v
  norm = Math.sqrt(norm) || 1
  return Array.from(data, (v) => v / norm)
}

module.exports = { embedFace }

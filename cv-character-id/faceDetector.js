// Face detection stage. Assumes a YOLO-family ONNX export (config.faceDetectorModelPath) —
// see README.md "Models". If your model has a different output head, only
// decodeYoloOutput in geometry.js needs to change; this file stays the same.
const { runOnnx } = require('./onnxRunner')
const { decodeYoloOutput, standardNms } = require('./geometry')
const config = require('./config')

const CONF_THRESH = 0.5
const NMS_IOU = 0.5

/** Returns face boxes `{x1,y1,x2,y2,conf}` in the original panel image's pixel space. */
async function detectFaces(panelImageBuffer) {
  const { data, dims, letterbox } = await runOnnx(config.faceDetectorModelPath, panelImageBuffer, config.faceDetectorInputSize)
  const boxes = decodeYoloOutput(data, dims, letterbox, CONF_THRESH)
  return standardNms(boxes, NMS_IOU)
}

module.exports = { detectFaces }

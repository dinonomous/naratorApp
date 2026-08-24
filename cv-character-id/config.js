// Paths and tunables for the character-ID prototype. Edit these, not the pipeline.
const path = require('path')

// ponytail: hardcoded to this dev machine's Electron userData dir (see PLAN.md).
// Confirm/override if running against a different machine or a packaged build.
const APP_DATA_DIR = '/home/dineshwar/.config/my-nextron-app (development)'

module.exports = {
  dbPath: path.join(APP_DATA_DIR, 'app.db'),
  storageRoot: path.join(APP_DATA_DIR, 'storage'),

  seriesSlug: 'the-mafia-nanny-legacy',

  manifestPath: path.join(__dirname, 'manifest.json'),
  resultsPath: path.join(__dirname, 'results.jsonl'),

  // ONNX models live in the repo's existing resources/models/ — the same folder
  // electron-builder already ships via extraResources and main/ml/onnx.ts
  // resolves at runtime. So a model validated here is, byte for byte, the model
  // the packaged app loads; nothing is fetched or cached at run time.
  // Get them with `node fetchModels.js` + `exportDetector.py` (see README).
  faceDetectorModelPath: path.join(__dirname, '..', 'resources', 'models', 'anime-face-detector.onnx'),
  embedderModelPath: path.join(__dirname, '..', 'resources', 'models', 'vision_model.onnx'),

  // yolov8x6_animeface is a P6 model trained at 1280 — exporting/inferring at
  // 640 throws away most of its small-face recall. Must match exportDetector.py.
  faceDetectorInputSize: 1280,

  // Face box expansion: detectors hug eyes/nose/mouth, hair carries identity.
  faceMargin: 0.28,

  // Matching is done on *centred* embeddings (see geometry.meanVector), so the
  // absolute cosine is no longer in CLIP's compressed 0.80-0.93 band and the old
  // 0.75 cutoff is meaningless. The gap to the runner-up is what separates
  // identities here, so that's the real knob; the absolute floor just drops
  // vectors that match nothing at all.
  //
  // 0.15 comes from the 42-face sweep in diagnose.js: it keeps ~1/3 of faces,
  // and those were the ones that held up on visual inspection. Lower it to
  // trade precision for coverage — but measure, don't guess.
  matchMinGap: 0.15,
  matchThreshold: 0,
}

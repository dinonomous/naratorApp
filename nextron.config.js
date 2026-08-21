const path = require('path')

/**
 * Piscina worker-thread files (main/ml/workers/*.worker.ts) must be separately
 * loadable .js files on disk — Node's Worker constructor needs a real path,
 * so they can't be inlined into the single background.js bundle the rest of
 * main/ compiles into. This adds them as their own webpack entries, compiled
 * to app/ml/workers/*.worker.js alongside background.js/preload.js.
 */
function webpack(config) {
  config.entry = {
    ...config.entry,
    'ml/workers/yolo.worker': path.join(__dirname, 'main/ml/workers/yolo.worker.ts'),
    'ml/workers/kokoro.worker': path.join(__dirname, 'main/ml/workers/kokoro.worker.ts'),
    'ml/workers/ocr.worker': path.join(__dirname, 'main/ml/workers/ocr.worker.ts'),
  }
  return config
}

module.exports = { webpack }

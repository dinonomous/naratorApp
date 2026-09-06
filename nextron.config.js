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
    'ml/workers/clip.worker': path.join(__dirname, 'main/ml/workers/clip.worker.ts'),
    'ml/workers/kokoro.worker': path.join(__dirname, 'main/ml/workers/kokoro.worker.ts'),
  }
  // No `resolve.alias` for `~/…` here on purpose: nextron already installs
  // tsconfig-paths-webpack-plugin, so the `paths` in tsconfig.json ("~/*" ->
  // "./main/*") are what the build resolves. Adding an alias too would be a
  // second source of truth that can silently drift from the tsconfig.
  //
  // Note main/background.ts and main/preload.ts must stay at exactly those
  // paths — nextron hard-codes them as the two webpack entries (only the
  // parent dir is configurable, via `mainSrcDir`). Everything else they need
  // lives in main/core/.
  return config
}

module.exports = { webpack }

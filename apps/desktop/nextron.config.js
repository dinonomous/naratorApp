const path = require('path')

/**
 * Piscina worker-thread files (main/ml/workers/*.worker.ts) must be separately
 * loadable .js files on disk — Node's Worker constructor needs a real path,
 * so they can't be inlined into the single main.js bundle the rest of
 * main/ compiles into. This adds them as their own webpack entries, compiled
 * to app/ml/workers/*.worker.js alongside main.js/preload.js.
 */
function webpack(config) {
  config.entry = {
    ...config.entry,
    'ml/workers/yolo.worker': path.join(__dirname, 'main/ml/workers/yolo.worker.ts'),
    'ml/workers/facebubble.worker': path.join(__dirname, 'main/ml/workers/facebubble.worker.ts'),
    'ml/workers/clip.worker': path.join(__dirname, 'main/ml/workers/clip.worker.ts'),
    'ml/workers/kokoro.worker': path.join(__dirname, 'main/ml/workers/kokoro.worker.ts'),
    'ml/workers/cleaning.worker': path.join(__dirname, 'main/ml/workers/cleaning.worker.ts'),
    'ml/workers/align.worker': path.join(__dirname, 'main/ml/workers/align.worker.ts'),
  }
  // No `resolve.alias` for `~/…` here on purpose: nextron already installs
  // tsconfig-paths-webpack-plugin, so the `paths` in tsconfig.json ("~/*" ->
  // "./main/*") are what the build resolves. Adding an alias too would be a
  // second source of truth that can silently drift from the tsconfig.
  //
  // Note main/main.ts and main/preload.ts must stay at exactly those paths —
  // nextron hard-codes them as its entries (only the parent dir is configurable,
  // via `mainSrcDir`). Everything else they need lives in main/core/. Since
  // nextron 10 this hook sees only the main config; the preload is built separately.
  return config
}

module.exports = {
  // nextron 10 defaults this to 0 (9 waited 10s), so dev gave up before `next dev` was listening.
  startupDelay: 10000,
  webpack,
}

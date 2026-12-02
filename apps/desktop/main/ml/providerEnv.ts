/**
 * ONNX_EXECUTION_PROVIDERS, trimmed and lowercased; [] when unset. Read off `process.env` rather than
 * core/config.ts because the worker threads that open sessions cannot import config (it imports electron).
 * Import-free for the same reason.
 */
export const envProviders = (): string[] =>
  (process.env.ONNX_EXECUTION_PROVIDERS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)

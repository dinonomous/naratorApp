import log from './logger'

/**
 * Logs when the main thread was blocked: a 500 ms tick that arrives late by more than `thresholdMs` means something
 * ran synchronously that long. A 20 s block timed out a token refresh (plan 37 F1); this puts the next one in
 * main.log beside the calls that were running.
 */
export function startStallWatch(thresholdMs = 1500): void {
  const tick = 500
  let last = Date.now()
  setInterval(() => {
    const now = Date.now()
    const late = now - last - tick
    if (late > thresholdMs) log.warn(`[stall] main thread blocked ~${late} ms`)
    last = now
  }, tick).unref()
}

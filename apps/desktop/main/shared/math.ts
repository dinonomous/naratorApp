/** Small numeric helpers several features need. Import-free: the renderer and tools/checks run it. */

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))

export const clamp01 = (v: number): number => clamp(v, 0, 1)

/** `value` clamped into `[lo, hi]`, or `fallback` when it is not a finite number (a hand-edited row, a missing field). */
export const clampOr = (value: unknown, [lo, hi]: readonly [number, number], fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value, lo, hi) : fallback

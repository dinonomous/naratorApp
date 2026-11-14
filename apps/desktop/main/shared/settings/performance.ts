import os from 'os'

/** Local work budgets. Changes apply to newly admitted tasks; native passes finish before Stop or thread changes. */
export const PERFORMANCE_MODES = ['quiet', 'balanced', 'fast'] as const
export type PerformanceMode = (typeof PERFORMANCE_MODES)[number]

export const DEFAULT_PERFORMANCE_MODE: PerformanceMode = 'balanced'

export const PERFORMANCE_LABELS: Record<PerformanceMode, { label: string; summary: string }> = {
  quiet: { label: 'Quiet', summary: 'Keeps your computer responsive while it works. Local processing takes longer.' },
  balanced: { label: 'Balanced', summary: 'Balances local processing with room for your other apps.' },
  fast: { label: 'Fast', summary: 'Uses more CPU and memory for local processing. Other apps may feel slower.' },
}

export interface PerformanceProfile {
  /** ffmpeg processes running at once, across the whole app. */
  ffmpegSlots: number
  /** OS priority (nice) each ffmpeg starts at: os.constants.priority, where higher yields more. */
  ffmpegPriority: number
  /** Yield after each GPU pass. CPU execution does not wait. */
  gpuBreathMs: number
  cpuThreads: number
  alignThreads: number
  ttsWorkers: number
}

const { PRIORITY_LOW, PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = os.constants.priority

// Clip throughput plateaus at eight: 16 panel clips on a Ryzen 8845HS (8c/16t), one filter thread per ffmpeg, took
// 15.39s at 8 concurrent, 15.30s at 12, 15.31s at 16, and every extra process holds decoded 1080p frames.
// A cap measured on one laptop, not a universal optimum.
const MAX_FFMPEG_JOBS = 8
// Kokoro measured ~670 MiB per session. Reserve headroom and spend at most a quarter of RAM on its pool.
const KOKORO_SESSION_BYTES = 768 * 1024 * 1024

export function performanceProfile(
  mode: PerformanceMode = current,
  cpus: number = os.availableParallelism(),
  memoryBytes: number = os.totalmem(),
): PerformanceProfile {
  const slots = (n: number, cap: number) => Math.max(1, Math.min(cap, Math.floor(n)))
  const ttsMemoryCap = slots(memoryBytes / 4 / KOKORO_SESSION_BYTES, 8)
  const cpuThreads = slots(mode === 'quiet' ? cpus / 4 : mode === 'balanced' ? cpus / 2 : cpus - 1, cpus)
  const common = { cpuThreads, alignThreads: Math.min(4, cpuThreads) }
  switch (mode) {
    case 'quiet':
      return {
        ...common,
        ffmpegSlots: slots(cpus / 4, MAX_FFMPEG_JOBS / 2),
        ffmpegPriority: PRIORITY_LOW,
        gpuBreathMs: 400,
        ttsWorkers: slots(cpus / 4, Math.min(2, ttsMemoryCap)),
      }
    case 'balanced':
      return {
        ...common,
        ffmpegSlots: slots(cpus / 2, MAX_FFMPEG_JOBS),
        ffmpegPriority: PRIORITY_BELOW_NORMAL,
        gpuBreathMs: 150,
        ttsWorkers: slots(cpus / 2, Math.min(4, ttsMemoryCap)),
      }
    case 'fast':
      return {
        ...common,
        ffmpegSlots: slots(cpus, MAX_FFMPEG_JOBS),
        ffmpegPriority: PRIORITY_NORMAL,
        gpuBreathMs: 0,
        ttsWorkers: slots(cpus - 1, ttsMemoryCap),
      }
  }
}

let current: PerformanceMode = DEFAULT_PERFORMANCE_MODE

export function performanceMode(): PerformanceMode {
  return current
}

/** In-memory only; shared/settings `savePerformanceMode` is the persisted path. */
export function setPerformanceMode(mode: PerformanceMode): void {
  current = mode
}

export function isPerformanceMode(value: unknown): value is PerformanceMode {
  return typeof value === 'string' && (PERFORMANCE_MODES as readonly string[]).includes(value)
}

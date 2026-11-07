import os from 'os'

/**
 * How hard the app's heavy local work pushes the machine: Settings → Performance, one app-wide choice.
 *
 * It covers what can change from one process to the next, so a change applies to work already running:
 * how many ffmpeg processes run at once (shared by every render in the app, so two chapters rendering split
 * the cap instead of doubling it), the OS priority they run at, and the pause the GPU queue leaves between
 * inferences so the desktop keeps drawing (ml/inferenceQueue.ts). ONNX thread counts and the TTS pool are
 * fixed when a pool starts, so they are not in here.
 *
 * Priority is the half that keeps the computer usable. A low-priority ffmpeg still gets every idle core,
 * so an otherwise idle machine renders at the same speed; it only steps aside when something else (the
 * user's editor, a browser) wants the CPU.
 *
 * Electron-free and DB-free: shared/media/ffmpeg.ts reads it per process and tools/checks runs it under plain
 * node. shared/settings persists the choice; main.ts applies it at startup, the settings router on change.
 */

export const PERFORMANCE_MODES = ['quiet', 'balanced', 'fast'] as const
export type PerformanceMode = (typeof PERFORMANCE_MODES)[number]

export const DEFAULT_PERFORMANCE_MODE: PerformanceMode = 'balanced'

export const PERFORMANCE_LABELS: Record<PerformanceMode, { label: string; summary: string }> = {
  quiet: { label: 'Quiet', summary: 'Keeps your computer responsive while it works. Videos take longer to render.' },
  balanced: { label: 'Balanced', summary: 'Renders at a good pace and steps aside when your other apps need the CPU.' },
  fast: { label: 'Fast', summary: 'Renders as fast as it can. Other apps may feel slow while a video renders.' },
}

export interface PerformanceProfile {
  /** ffmpeg processes running at once, across the whole app. */
  ffmpegSlots: number
  /** OS priority (nice) each ffmpeg starts at: os.constants.priority, where higher yields more. */
  ffmpegPriority: number
  /**
   * Idle gap after each GPU inference (ml/inferenceQueue.ts). On a laptop the GPU running the 1280² face pass
   * also draws the desktop, and back-to-back Dawn compute submissions starve the compositor: the machine stops
   * responding for the whole stage. The gap hands the GPU back between panels (~10% wall time at 150ms).
   * ponytail: a fixed pause, not a scheduler; onnxruntime-node exposes no GPU priority or preemption.
   */
  gpuBreathMs: number
}

const { PRIORITY_LOW, PRIORITY_BELOW_NORMAL, PRIORITY_NORMAL } = os.constants.priority

/** More concurrent clip renders than this buy nothing (measured below); every mode stays at or under it. */
const PLATEAU = 8

/**
 * Fast's slot count is the measured plateau: over 16 panel clips on a Ryzen 8845HS (8c/16t), each ffmpeg held to
 * one filter thread (CONCURRENT_FFMPEG_FLAGS), throughput is flat from 8 concurrent upward (8: 15.39s, 12: 15.30s,
 * 16: 15.31s), and every extra process holds decoded 1080p frames. Balanced and Quiet give up half and three
 * quarters of the cores (Quiet at most half the plateau), so on that machine Balanced keeps the plateau and differs
 * from Fast only in priority and the GPU pause.
 * The 150ms GPU breath was the old fixed CAST_GPU_BREATH_MS (~10% wall time on the cast stage).
 */
export function performanceProfile(mode: PerformanceMode = current, cpus: number = os.cpus().length || 4): PerformanceProfile {
  const slots = (n: number, cap: number) => Math.max(1, Math.min(cap, Math.floor(n)))
  switch (mode) {
    case 'quiet':
      return { ffmpegSlots: slots(cpus / 4, PLATEAU / 2), ffmpegPriority: PRIORITY_LOW, gpuBreathMs: 400 }
    case 'balanced':
      return { ffmpegSlots: slots(cpus / 2, PLATEAU), ffmpegPriority: PRIORITY_BELOW_NORMAL, gpuBreathMs: 150 }
    case 'fast':
      return { ffmpegSlots: slots(cpus, PLATEAU), ffmpegPriority: PRIORITY_NORMAL, gpuBreathMs: 0 }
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

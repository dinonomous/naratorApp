import { CancelledError } from '../shared/cancel'
import type { ManagedSession, SessionTuning } from './session'

export interface WorkerControl {
  threads: number
  gpuBreathMs: number
  cancelled: Int32Array
}
export interface WorkerTask<T> {
  input: T
  control: WorkerControl
}

/** Raw tasks remain usable by standalone model evals. */
export function unpackTask<T>(task: T | WorkerTask<T>): { input: T; control?: WorkerControl } {
  return task && typeof task === 'object' && 'control' in task ? (task as WorkerTask<T>) : { input: task as T }
}

export function checkWorkerCancelled(control?: WorkerControl): void {
  if (control && Atomics.load(control.cancelled, 0)) throw new CancelledError()
}

/** Check shared Stop state between native passes; worker event-loop messages cannot interrupt native inference. */
export function controlledSession(session: ManagedSession, control?: WorkerControl) {
  return {
    inputNames: session.inputNames,
    outputNames: session.outputNames,
    async run(feeds: Parameters<ManagedSession['run']>[0]) {
      checkWorkerCancelled(control)
      const result = await session.run(
        feeds,
        control && {
          intraOpNumThreads: control.threads,
          gpuBreathMs: control.gpuBreathMs,
          checkCancelled: () => checkWorkerCancelled(control),
        },
      )
      checkWorkerCancelled(control)
      return result
    },
  }
}

/** Cold workers use the admitted task's budget instead of reopening immediately after the initial load. */
export function taskTuning(tuning: SessionTuning | undefined, control?: WorkerControl): SessionTuning {
  return control ? { ...tuning, intraOpNumThreads: control.threads } : (tuning ?? {})
}

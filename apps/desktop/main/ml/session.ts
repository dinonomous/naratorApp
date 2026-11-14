import { InferenceSession } from 'onnxruntime-node'
import { setTimeout as sleep } from 'node:timers/promises'

/**
 * How a session gets its bytes: a plain file path (dev, or a model that's
 * never encrypted), or a function that decrypts one on demand. Always a
 * function — even the plain-path case — so callers never hold a path/plaintext
 * choice themselves, and so ManagedSession can call it again on a CPU reopen
 * without ever storing the plaintext as a field.
 */
export type ByteSource = () => Promise<string | Uint8Array>

/**
 * Prefer CUDA, then native WebGPU, with CPU fallback. Availability and speed depend on
 * the packaged runtime, model and driver; a successful open is not a benchmark.
 * ONNX_EXECUTION_PROVIDERS overrides normal selection, never forced CPU recovery.
 * WebGPU support in the Node binding is experimental; validate platform changes with
 * tools/evals/resource-bench.mjs before changing the shipped preference.
 */
const DEFAULT_PROVIDERS = ['cuda', 'webgpu', 'cpu']

function providerList(override?: string[]): string[] {
  const env = (process.env.ONNX_EXECUTION_PROVIDERS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  if (env.length > 0) return env
  return override?.length ? override : DEFAULT_PROVIDERS
}

export interface SessionTuning {
  /**
   * Providers to try instead of the default cascade — for a model measured to
   * be SLOWER on the GPU. Kokoro is the one: 2,159 of its 2,337 nodes do run on
   * WebGPU, but they are small and sequential, so it is bound by per-node
   * dispatch rather than throughput and lands 24-40% behind CPU (measured at
   * 40/70/120 tokens). The opposite of the face detector, which is a handful of
   * large convolutions. `ONNX_EXECUTION_PROVIDERS` still overrides this.
   */
  providers?: string[]
  /**
   * ORT's intra-op thread count. Set to 1 when several sessions run at once:
   * each one otherwise sizes its pool to the whole machine and they fight.
   * Measured on 24 Kokoro synths — 4 sessions at default threads took 17.2s,
   * 8 sessions at one thread each took 10.4s.
   */
  intraOpNumThreads?: number
}

/**
 * `session.run()` in onnxruntime-node is synchronous under its promise — it
 * holds the thread for the whole forward pass (measured: zero timer ticks
 * during a 3.3s run). So every caller of this belongs on a worker thread, not
 * on the Electron main thread, however small the model looks.
 */
export async function createSession(source: ByteSource, label: string, tuning: SessionTuning = {}): Promise<InferenceSession> {
  return (await openSession(source, label, tuning)).session
}

// bytes is either a path (create(uri, opts)) or the plaintext (create(buffer,
// opts)) — onnxruntime-node's factory has a separate overload per type, so this
// picks the one TS can check rather than a single ambiguous call.
function createFrom(bytes: string | Uint8Array, options: InferenceSession.SessionOptions): Promise<InferenceSession> {
  return typeof bytes === 'string' ? InferenceSession.create(bytes, options) : InferenceSession.create(bytes, options)
}

async function openSession(
  source: ByteSource,
  label: string,
  tuning: SessionTuning,
  providers = providerList(tuning.providers),
): Promise<{ session: InferenceSession; provider: string }> {
  const failures: string[] = []
  // Fetched/decrypted once and reused across the provider cascade below — not
  // once per provider tried. The local `bytes` binding is the only place the
  // plaintext lives; it drops out of scope (and is GC-eligible) once this
  // function returns, matching modelFormat.ts's own "never store it" rule.
  const bytes = await source()

  for (const ep of providers) {
    try {
      const session = await createFrom(bytes, {
        executionProviders: [ep],
        ...(tuning.intraOpNumThreads ? { intraOpNumThreads: tuning.intraOpNumThreads } : {}),
      })
      console.log(`[ONNX] ${label} on "${ep}"${failures.length ? ` (after ${failures.join(', ')})` : ''}`)
      return { session, provider: ep }
    } catch (err) {
      failures.push(`${ep}: ${(err as Error).message.split('\n')[0]}`)
    }
  }
  throw new Error(`[ONNX] ${label}: no usable execution provider — ${failures.join(' | ')}`)
}

/**
 * A session that survives its own execution provider.
 *
 * Creation succeeding proves nothing about the provider: WebGPU (Dawn) opens
 * fine and then fails *per run* — observed on an AMD integrated GPU as
 * `WebGPU validation failed. Command encoding already finished.` on panel after
 * panel, and eventually as a SIGTRAP that took the whole app down. So the
 * first failing run is treated as a verdict on the provider, not on the input:
 * the session is reopened on cpu and never returns to the GPU for the life of
 * the process. One slow stage beats a dead app, and the alternative — every
 * user on a flaky driver having to discover an env var — isn't one.
 *
 * The retry is deliberately NOT bounded per call: a cpu session that throws is
 * a real error (bad tensor, OOM) and belongs to the caller.
 */
export class ManagedSession {
  private unavailable: unknown
  private constructor(
    private session: InferenceSession,
    private provider: string,
    private readonly source: ByteSource,
    private readonly label: string,
    private readonly tuning: SessionTuning,
  ) {}

  static async open(source: ByteSource, label: string, tuning: SessionTuning = {}): Promise<ManagedSession> {
    const { session, provider } = await openSession(source, label, tuning)
    return new ManagedSession(session, provider, source, label, { ...tuning })
  }

  get inputNames(): readonly string[] {
    return this.session.inputNames
  }

  get outputNames(): readonly string[] {
    return this.session.outputNames
  }

  get executionProvider(): string {
    return this.provider
  }

  async run(
    feeds: InferenceSession.FeedsType,
    {
      signal,
      gpuBreathMs = 0,
      intraOpNumThreads,
      checkCancelled: checkTask,
    }: { signal?: AbortSignal; gpuBreathMs?: number; intraOpNumThreads?: number; checkCancelled?: () => void } = {},
  ): Promise<InferenceSession.ReturnType> {
    const checkCancelled = () => {
      signal?.throwIfAborted()
      checkTask?.()
    }
    checkCancelled()
    if (this.unavailable) throw this.unavailable
    if (intraOpNumThreads !== undefined && intraOpNumThreads !== this.tuning.intraOpNumThreads) {
      if (!Number.isInteger(intraOpNumThreads) || intraOpNumThreads < 1) throw new Error('ONNX thread count must be a positive integer')
      await this.releaseSession()
      try {
        const tuning = { ...this.tuning, intraOpNumThreads }
        const reopened = await openSession(this.source, this.label, tuning, [this.provider])
        this.session = reopened.session
        this.tuning.intraOpNumThreads = intraOpNumThreads
      } catch (err) {
        this.unavailable = err
        throw err
      }
    }
    checkCancelled()
    const usedGpu = this.provider !== 'cpu'
    try {
      const result = await this.runWithRecovery(feeds, checkCancelled)
      checkCancelled()
      return result
    } finally {
      // Yield per forward pass, including failures, only when a GPU was used.
      if (usedGpu && gpuBreathMs > 0) {
        await sleep(gpuBreathMs, undefined, { signal }).catch((err) => {
          checkCancelled()
          throw err
        })
      }
    }
  }

  private async releaseSession(): Promise<void> {
    try {
      await this.session.release()
    } catch (err) {
      console.warn(`[ONNX] ${this.label}: failed to release session`, err)
    }
  }

  private async runWithRecovery(feeds: InferenceSession.FeedsType, checkCancelled: () => void): Promise<InferenceSession.ReturnType> {
    try {
      return await this.session.run(feeds)
    } catch (err) {
      checkCancelled()
      if (this.provider === 'cpu') throw err
      console.warn(
        `[ONNX] ${this.label} failed on "${this.provider}" (${(err as Error).message.split('\n')[0]}) — reopening on cpu for the rest of this run`,
      )
      await this.releaseSession()
      try {
        // Recovery must bypass the environment's normal provider preference.
        const reopened = await openSession(this.source, this.label, this.tuning, ['cpu'])
        this.session = reopened.session
        this.provider = reopened.provider
        checkCancelled()
        return await this.session.run(feeds)
      } catch (cpuError) {
        const recoveryError = new AggregateError([err, cpuError], `[ONNX] ${this.label}: GPU inference and CPU recovery both failed`)
        if (this.provider !== 'cpu') this.unavailable = recoveryError
        checkCancelled()
        throw recoveryError
      }
    }
  }
}

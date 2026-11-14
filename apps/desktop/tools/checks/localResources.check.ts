// Pins mode/memory budgets and shared Stop being observed between native worker passes.
import assert from 'node:assert/strict'
import { performanceProfile, PERFORMANCE_MODES } from '../../main/shared/settings/performance'
import { controlledSession, unpackTask, taskTuning, type WorkerControl } from '../../main/ml/workerTask'
import { InferenceSession } from 'onnxruntime-node'
import { ManagedSession } from '../../main/ml/session'

async function main() {
  for (const cpus of [1, 2, 8, 16, 64])
    for (const ram of [2, 4, 8, 16, 32]) {
      const profiles = PERFORMANCE_MODES.map((mode) => performanceProfile(mode, cpus, ram * 1024 ** 3))
      for (const p of profiles) {
        assert.ok(p.ttsWorkers >= 1 && p.ttsWorkers <= 8)
        assert.ok(p.cpuThreads >= 1 && p.cpuThreads <= cpus)
        assert.ok(p.alignThreads >= 1 && p.alignThreads <= Math.min(4, p.cpuThreads))
      }
      assert.ok(profiles[0].ttsWorkers <= profiles[1].ttsWorkers && profiles[1].ttsWorkers <= profiles[2].ttsWorkers)
    }
  assert.equal(performanceProfile('fast', 32, 4 * 1024 ** 3).ttsWorkers, 1, 'small RAM cannot start eight Kokoro sessions')
  assert.equal(performanceProfile('quiet', 32, 32 * 1024 ** 3).ttsWorkers, 2)
  assert.equal(performanceProfile('fast', 32, 32 * 1024 ** 3).ttsWorkers, 8)
  const control: WorkerControl = { threads: 2, gpuBreathMs: 150, cancelled: new Int32Array(new SharedArrayBuffer(4)) }
  let calls = 0
  const session = controlledSession(
    {
      inputNames: ['x'],
      outputNames: ['y'],
      async run(_feeds: unknown, options: { intraOpNumThreads: number; checkCancelled: () => void }) {
        calls++
        assert.equal(options.intraOpNumThreads, 2)
        Atomics.store(control.cancelled, 0, 1)
        options.checkCancelled()
        return {}
      },
    } as unknown as ManagedSession,
    control,
  )
  await assert.rejects(session.run({}), /cancelled/)
  await assert.rejects(session.run({}), /cancelled/)
  assert.equal(calls, 1, 'next native pass never starts after Stop')
  assert.deepEqual(unpackTask([1, 2]), { input: [1, 2] }, 'eval raw input remains compatible')
  const create = InferenceSession.create
  const providers = process.env.ONNX_EXECUTION_PROVIDERS
  const openedThreads: number[] = []
  InferenceSession.create = (async (_source: unknown, options: InferenceSession.SessionOptions) => {
    openedThreads.push(options.intraOpNumThreads!)
    return { inputNames: ['x'], outputNames: ['y'], run: async () => ({}), release: async () => undefined } as unknown as InferenceSession
  }) as typeof InferenceSession.create
  try {
    process.env.ONNX_EXECUTION_PROVIDERS = 'cpu'
    Atomics.store(control.cancelled, 0, 0)
    const native = await ManagedSession.open(async () => 'unused.onnx', 'cold-worker', taskTuning({ intraOpNumThreads: 8 }, control))
    await controlledSession(native, control).run({})
    assert.deepEqual(openedThreads, [2], 'cold worker uses current budget without loading twice')
    const next = { ...control, threads: 1 }
    await controlledSession(native, next).run({})
    await controlledSession(native, next).run({})
    assert.deepEqual(openedThreads, [2, 1], 'later mode change reopens exactly once')
  } finally {
    InferenceSession.create = create
    if (providers === undefined) delete process.env.ONNX_EXECUTION_PROVIDERS
    else process.env.ONNX_EXECUTION_PROVIDERS = providers
  }
  console.log('localResources.check: ok')
}
void main()

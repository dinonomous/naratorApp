/** Pins forced CPU recovery under a global GPU override, cleanup, and safe thread changes without loading models. */
import assert from 'node:assert/strict'
import { InferenceSession } from 'onnxruntime-node'
import { ManagedSession } from '../../main/ml/session'

async function main() {
  const originalCreate = InferenceSession.create
  const originalProviders = process.env.ONNX_EXECUTION_PROVIDERS
  const events: string[] = []
  let gpuFails = true
  let cpuFails = false
  let cpuOpenFails = false
  let releaseFails = false
  let onCpuOpen = () => {}
  const gpuError = new Error('GPU failed')
  const cpuError = new Error('CPU failed')
  InferenceSession.create = (async (_bytes: unknown, options: InferenceSession.SessionOptions) => {
    const provider = options.executionProviders![0] as string
    events.push(`open:${provider}:${options.intraOpNumThreads ?? 'default'}`)
    if (provider === 'cpu') onCpuOpen()
    if (provider === 'cpu' && cpuOpenFails) throw new Error('CPU open failed')
    return {
      inputNames: ['input'],
      outputNames: ['output'],
      async run() {
        events.push(`run:${provider}`)
        if (provider !== 'cpu' && gpuFails) throw gpuError
        if (provider === 'cpu' && cpuFails) throw cpuError
        return {}
      },
      async release() {
        events.push(`release:${provider}`)
        if (releaseFails) throw new Error('release failed')
      },
    } as unknown as InferenceSession
  }) as typeof InferenceSession.create
  try {
    process.env.ONNX_EXECUTION_PROVIDERS = 'webgpu,cpu'
    const session = await ManagedSession.open(async () => 'unused.onnx', 'stub')
    await session.run({})
    assert.equal(session.executionProvider, 'cpu')
    assert.deepEqual(events, ['open:webgpu:default', 'run:webgpu', 'release:webgpu', 'open:cpu:default', 'run:cpu'])
    events.length = 0
    await session.run({}, { intraOpNumThreads: 2 })
    await session.run({}, { intraOpNumThreads: 2 })
    assert.deepEqual(
      events,
      ['release:cpu', 'open:cpu:2', 'run:cpu', 'run:cpu'],
      'thread change must preserve CPU fallback and reopen only once',
    )
    const stopped = new AbortController()
    stopped.abort(new Error('stopped'))
    events.length = 0
    await assert.rejects(session.run({}, { signal: stopped.signal }), /stopped/)
    assert.deepEqual(events, [])
    await assert.rejects(session.run({}, { intraOpNumThreads: 0 }), /positive integer/)

    cpuFails = true
    const broken = await ManagedSession.open(async () => 'unused.onnx', 'stub')
    await assert.rejects(broken.run({}), (err: unknown) => {
      assert.ok(err instanceof AggregateError)
      assert.deepEqual(err.errors, [gpuError, cpuError])
      return true
    })
    cpuFails = false
    await broken.run({})
    assert.equal(broken.executionProvider, 'cpu', 'an input error must not poison the reopened CPU session')
    const cpuStop = new AbortController()
    const timer = setImmediate(() => cpuStop.abort(new Error('CPU should not sleep')))
    await broken.run({}, { gpuBreathMs: 10_000, signal: cpuStop.signal })
    clearImmediate(timer)

    cpuOpenFails = true
    const cannotReopen = await ManagedSession.open(async () => 'unused.onnx', 'stub')
    await assert.rejects(cannotReopen.run({}), AggregateError)
    const attempts = events.length
    await assert.rejects(cannotReopen.run({}), AggregateError)
    assert.equal(events.length, attempts, 'a released session must not run after CPU open failed')
    cpuOpenFails = false

    const cancelledReopen = await ManagedSession.open(async () => 'unused.onnx', 'stub')
    const reopenStop = new AbortController()
    const stopReason = new Error('stopped during CPU reopen')
    cpuOpenFails = true
    onCpuOpen = () => reopenStop.abort(stopReason)
    await assert.rejects(cancelledReopen.run({}, { signal: reopenStop.signal }), (err: unknown) => err === stopReason)
    cpuOpenFails = false
    onCpuOpen = () => {}
    const callsAfterStop = events.length
    await assert.rejects(cancelledReopen.run({}), AggregateError)
    assert.equal(events.length, callsAfterStop, 'cancelled failed reopen must not reuse the released GPU session')

    releaseFails = true
    const originalWarn = console.warn
    const warnings: unknown[][] = []
    console.warn = (...args: unknown[]) => {
      warnings.push(args)
    }
    try {
      const releaseFailure = await ManagedSession.open(async () => 'unused.onnx', 'stub')
      await releaseFailure.run({})
      assert.equal(releaseFailure.executionProvider, 'cpu')
      assert.ok(warnings.some((args) => String(args[0]).includes('failed to release')))
    } finally {
      console.warn = originalWarn
      releaseFails = false
    }
    gpuFails = false
    const healthy = await ManagedSession.open(async () => 'unused.onnx', 'stub')
    await healthy.run({})
    assert.equal(healthy.executionProvider, 'webgpu')
  } finally {
    InferenceSession.create = originalCreate
    if (originalProviders === undefined) delete process.env.ONNX_EXECUTION_PROVIDERS
    else process.env.ONNX_EXECUTION_PROVIDERS = originalProviders
  }
  console.log('session.check: ok')
}
void main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})

// The face detector on the GPU, for build_dataset.py (config.yaml pull.gpu). Python has no GPU runtime on a
// machine without CUDA; onnxruntime-node bundles WebGPU (Dawn over Vulkan), the path the app itself uses.
// stdin: float32 frames of 1x3xSxS. stdout: one JSON line (output names), then per frame one JSON line
// (each output's dims) followed by the outputs' raw float32 bytes.
const ort = require('onnxruntime-node')
const [model, size] = [process.argv[2], Number(process.argv[3])]
const frame = 3 * size * size * 4

;(async () => {
  const session = await ort.InferenceSession.create(model, { executionProviders: ['webgpu'] })
  process.stdout.write(JSON.stringify(session.outputNames) + '\n')
  let held = Buffer.alloc(0)
  for await (const chunk of process.stdin) {
    held = held.length ? Buffer.concat([held, chunk]) : chunk
    while (held.length >= frame) {
      const x = new Float32Array(new Uint8Array(held.subarray(0, frame)).buffer)
      held = held.subarray(frame)
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, size, size]) })
      const tensors = session.outputNames.map((name) => out[name])
      process.stdout.write(JSON.stringify(tensors.map((t) => t.dims)) + '\n')
      for (const t of tensors) process.stdout.write(Buffer.from(t.data.buffer, t.data.byteOffset, t.data.byteLength))
    }
  }
})().catch((err) => {
  console.error(`gpu_detect: ${err.message.split('\n')[0]}`)
  process.exit(1)
})

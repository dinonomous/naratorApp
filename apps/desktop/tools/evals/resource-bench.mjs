/** Local-only benchmark. Each provider gets a fresh process; no production settings or model downloads. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'

const require = createRequire(new URL('../../package.json', import.meta.url))
const script = fileURLToPath(import.meta.url)
const help = `Local resource benchmark (run from apps/desktop):
  node tools/evals/resource-bench.mjs onnx MODEL.onnx FEEDS.json PROVIDERS RUNS THREADS
  node tools/evals/resource-bench.mjs ffmpeg IMAGE CONCURRENCY_COUNTS CLIPS SECONDS
  node tools/evals/resource-bench.mjs --self-check
Examples:
  node tools/evals/resource-bench.mjs onnx resources/models/frame_detector.onnx /tmp/frame-feeds.json cpu,webgpu 5 2
  node tools/evals/resource-bench.mjs ffmpeg /tmp/panel.png 1,2,4 8 5
CPU is always the ONNX reference. Feed paths resolve relative to FEEDS.json.
JSON results go to stdout; runtime diagnostics go to stderr. See docs/desktop/performance-benchmarks.md.`

function positive(value, name) {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`)
  return n
}

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function environment() {
  return {
    platform: process.platform,
    arch: process.arch,
    os: os.release(),
    cpu: os.cpus()[0]?.model,
    logicalCpus: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    node: process.version,
  }
}

function compare(reference, actual) {
  if (reference.length !== actual.length) throw new Error('output length differs')
  let maxAbsoluteError = 0,
    squaredError = 0
  for (let i = 0; i < reference.length; i++) {
    if (!Number.isFinite(reference[i]) || !Number.isFinite(actual[i])) throw new Error('non-finite output')
    const error = Math.abs(reference[i] - actual[i])
    maxAbsoluteError = Math.max(maxAbsoluteError, error)
    squaredError += error * error
  }
  return { maxAbsoluteError, rootMeanSquaredError: Math.sqrt(squaredError / Math.max(1, reference.length)) }
}

async function feedsFrom(file, Tensor) {
  const spec = JSON.parse(await readFile(file, 'utf8'))
  const feeds = {}
  for (const [name, input] of Object.entries(spec)) {
    if (!Array.isArray(input.dims) || input.dims.some((n) => !Number.isSafeInteger(n) || n < 1))
      throw new Error(`${name}: dims must contain positive integers`)
    const constructors = { float32: Float32Array, int64: BigInt64Array, int32: Int32Array }
    const Type = constructors[input.type]
    if (!Type || typeof input.file !== 'string') throw new Error(`${name}: expected float32/int64/int32 and a binary file`)
    const bytes = await readFile(path.resolve(path.dirname(file), input.file))
    if (bytes.length !== input.dims.reduce((a, b) => a * b, 1) * Type.BYTES_PER_ELEMENT)
      throw new Error(`${name}: byte count does not match shape and type`)
    feeds[name] = new Tensor(input.type, new Type(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), input.dims)
  }
  if (!Object.keys(feeds).length) throw new Error('feeds cannot be empty')
  return feeds
}

async function inferenceChild([model, feedFile, provider, runsArg, threadsArg, output]) {
  const { InferenceSession, Tensor } = require('onnxruntime-node')
  const feeds = await feedsFrom(feedFile, Tensor)
  const start = performance.now()
  const session = await InferenceSession.create(model, {
    executionProviders: [provider],
    intraOpNumThreads: positive(threadsArg, 'threads'),
  })
  const loadMs = performance.now() - start
  try {
    let result
    const durations = []
    for (let i = 0; i <= positive(runsArg, 'runs'); i++) {
      const before = performance.now()
      result = await session.run(feeds)
      durations.push(performance.now() - before)
    }
    const outputs = []
    for (const [index, [name, tensor]] of Object.entries(result).entries()) {
      if (!['float32', 'float64', 'int32', 'int64'].includes(tensor.type)) throw new Error(`unsupported output type ${tensor.type}`)
      const file = `${output}.${index}.bin`
      const numbers = Float64Array.from(tensor.data, Number)
      if (tensor.type === 'int64' && numbers.some((n) => !Number.isSafeInteger(n)))
        throw new Error('int64 output exceeds exact numeric comparison range')
      await writeFile(file, Buffer.from(numbers.buffer))
      outputs.push({ name, type: tensor.type, dims: tensor.dims, file })
    }
    await writeFile(
      output,
      JSON.stringify({
        requestedProvider: provider,
        loadMs,
        firstRunMs: durations[0],
        warmRunMs: durations.slice(1),
        peakRssBytes: process.resourceUsage().maxRSS * 1024,
        rssBytes: process.memoryUsage().rss,
        outputs,
      }),
    )
  } finally {
    await session.release()
  }
}

async function onnx([modelArg, feedsArg, providersArg, runsArg, threadsArg]) {
  if (!modelArg || !feedsArg || !providersArg) throw new Error(help)
  positive(runsArg, 'runs')
  positive(threadsArg, 'threads')
  const model = path.resolve(modelArg),
    feeds = path.resolve(feedsArg)
  const feedSpec = JSON.parse(await readFile(feeds, 'utf8'))
  const inputs = await Promise.all(
    Object.entries(feedSpec).map(async ([name, input]) => ({
      name,
      type: input.type,
      dims: input.dims,
      sha256: await sha256(path.resolve(path.dirname(feeds), input.file)),
    })),
  )
  const providers = [...new Set(['cpu', ...providersArg.split(',')])]
  if (providers.some((p) => !/^[a-z][a-z0-9]*$/.test(p))) throw new Error('invalid provider list')
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'narator-resource-bench-'))
  const results = []
  let reference
  try {
    for (const provider of providers) {
      const output = path.join(scratch, provider + '.json')
      const child = spawnSync(process.execPath, [script, '_onnx', model, feeds, provider, runsArg, threadsArg, output], {
        stdio: ['ignore', process.stderr, process.stderr],
        timeout: 10 * 60_000,
      })
      if (child.status !== 0) {
        results.push({ provider, error: child.error?.message ?? `exit=${child.status}, signal=${child.signal}` })
        if (provider === 'cpu') throw new Error('CPU reference failed; comparison aborted')
        continue
      }
      const result = JSON.parse(await readFile(output, 'utf8'))
      if (!reference) reference = result.outputs
      result.errorAgainstCpu = []
      for (const expected of reference) {
        const actual = result.outputs.find((o) => o.name === expected.name)
        if (!actual || actual.type !== expected.type || JSON.stringify(actual.dims) !== JSON.stringify(expected.dims))
          throw new Error(`${provider}: output ${expected.name} type/shape differs`)
        const floats = async (file) => {
          const b = await readFile(file)
          return new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
        }
        result.errorAgainstCpu.push({ name: expected.name, ...compare(await floats(expected.file), await floats(actual.file)) })
      }
      result.outputs = result.outputs.map(({ file, ...metadata }) => metadata)
      results.push(result)
    }
    console.log(
      JSON.stringify(
        {
          kind: 'onnx',
          ...environment(),
          runtime: require('onnxruntime-node/package.json').version,
          model,
          modelSha256: await sha256(model),
          feeds,
          inputs,
          feedsSha256: await sha256(feeds),
          threads: Number(threadsArg),
          results,
        },
        null,
        2,
      ),
    )
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

async function ffmpeg([imageArg, countsArg, clipsArg, secondsArg]) {
  if (!imageArg || !countsArg) throw new Error(help)
  const image = path.resolve(imageArg),
    clips = positive(clipsArg, 'clips'),
    seconds = positive(secondsArg, 'seconds')
  const counts = [...new Set(countsArg.split(',').map((n) => positive(n, 'concurrency')))]
  const bin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg'
  const version = spawnSync(bin, ['-version'], { encoding: 'utf8' })
  if (version.status !== 0) throw new Error(version.error?.message ?? version.stderr)
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'narator-ffmpeg-bench-'))
  const results = []
  const children = new Set()
  let stopped = false
  const stop = () => {
    stopped = true
    for (const child of children) child.kill('SIGTERM')
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    const sharp = require('sharp')
    const background = path.join(scratch, 'background.tiff')
    const foreground = path.join(scratch, 'foreground.tiff')
    const prepStarted = performance.now()
    await sharp(image).resize(1920, 1080, { fit: 'cover' }).blur(24).linear(0.65).tiff({ compression: 'none' }).toFile(background)
    const fg = await sharp(image).resize(1600, 900, { fit: 'inside' }).ensureAlpha().tiff({ compression: 'none' }).toFile(foreground)
    const preparationMs = performance.now() - prepStarted
    const filter =
      `[1:v]scale=w='${fg.width}*(1+0.08*t/${seconds})':h='${fg.height}*(1+0.08*t/${seconds})':eval=frame:flags=lanczos[fg];` +
      `[0:v][fg]overlay=x='(W-w)/2':y='(H-h)/2':eval=frame[outv]`
    for (const concurrency of counts) {
      const start = performance.now()
      let next = 0
      const completed = await Promise.allSettled(
        Array.from({ length: Math.min(concurrency, clips) }, async () => {
          while (next < clips) {
            if (stopped) throw new Error('benchmark cancelled')
            const i = next++
            await new Promise((resolve, reject) => {
              // Same expensive operations as the app; this fixed benchmark scene excludes audio/watermark/shadow.
              const child = spawn(
                bin,
                [
                  '-hide_banner',
                  '-loglevel',
                  'error',
                  '-y',
                  '-filter_threads',
                  '1',
                  '-filter_complex_threads',
                  '1',
                  '-loop',
                  '1',
                  '-i',
                  background,
                  '-loop',
                  '1',
                  '-i',
                  foreground,
                  '-t',
                  String(seconds),
                  '-filter_complex',
                  filter,
                  '-map',
                  '[outv]',
                  '-r',
                  '24',
                  '-c:v',
                  'libx264',
                  '-threads:v',
                  '1',
                  '-preset',
                  'veryfast',
                  '-crf',
                  '22',
                  '-pix_fmt',
                  'yuv420p',
                  '-an',
                  path.join(scratch, `${i}.mp4`),
                ],
                { stdio: ['ignore', 'ignore', 'inherit'], timeout: 10 * 60_000 },
              )
              children.add(child)
              child.on('error', reject)
              child.on('close', (code, signal) => {
                children.delete(child)
                code === 0 ? resolve() : reject(new Error(`ffmpeg exit=${code} signal=${signal}`))
              })
            })
          }
        }),
      )
      const failed = completed.find((r) => r.status === 'rejected')
      if (failed) throw failed.reason
      results.push({ concurrency, wallMs: performance.now() - start })
    }
    console.log(
      JSON.stringify(
        {
          kind: 'ffmpeg-animation-proxy',
          ...environment(),
          ffmpeg: version.stdout.split('\n')[0],
          image,
          imageSha256: await sha256(image),
          clips,
          seconds,
          preparationMs,
          filter,
          results,
          memory: 'not sampled; FFmpeg children are outside parent RSS',
        },
        null,
        2,
      ),
    )
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
    await rm(scratch, { recursive: true, force: true })
  }
}

async function selfCheck() {
  assert.deepEqual(compare([1, 2], [1, 4]), { maxAbsoluteError: 2, rootMeanSquaredError: Math.sqrt(2) })
  assert.throws(() => compare([1], [1, 2]), /length/)
  assert.throws(() => compare([NaN], [1]), /non-finite/)
  assert.throws(() => positive('0', 'runs'), /positive/)
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'narator-bench-check-'))
  try {
    await writeFile(path.join(scratch, 'x.bin'), Buffer.from(new Float32Array([1, 2]).buffer))
    const file = path.join(scratch, 'feeds.json')
    await writeFile(file, JSON.stringify({ x: { type: 'float32', dims: [1, 2], file: 'x.bin' } }))
    const { Tensor } = require('onnxruntime-node')
    assert.deepEqual(Array.from((await feedsFrom(file, Tensor)).x.data), [1, 2])
    await writeFile(file, JSON.stringify({ x: { type: 'float32', dims: [1, 3], file: 'x.bin' } }))
    await assert.rejects(feedsFrom(file, Tensor), /byte count/)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  console.log('resource-bench self-check: ok')
}

const [command, ...args] = process.argv.slice(2)
try {
  if (!command || command === '--help') console.log(help)
  else if (command === '--self-check') await selfCheck()
  else if (command === '_onnx') await inferenceChild(args)
  else if (command === 'onnx') await onnx(args)
  else if (command === 'ffmpeg') await ffmpeg(args)
  else throw new Error(help)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

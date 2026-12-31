// D-4: the model download's byte handling against a real local http server: resume from a .part, the checksum gate,
// stale parts, a server that ignores Range. A wrong rule here ships a corrupt model that dies at launch (nextron
// marks deps external, so nothing else catches it) or re-downloads hundreds of MB the user already has.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fetchModelFile } from '../../main/features/models/download'

const body = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) % 251))
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

type Mode = 'ok' | 'ignore-range' | 'reject-range' | 'corrupt' | 'status'
let mode: Mode = 'ok'
let statusCode = 500
const seen: (string | undefined)[] = []

const server = http.createServer((req, res) => {
  seen.push(req.headers.range)
  if (mode === 'status') return void res.writeHead(statusCode).end('nope')
  const payload = mode === 'corrupt' ? Buffer.alloc(body.length, 1) : body
  const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
  if (range && mode === 'reject-range') return void res.writeHead(416).end('range not satisfiable')
  if (range && mode !== 'ignore-range') {
    const start = Number(range[1])
    res.writeHead(206, { 'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}` })
    return void res.end(payload.subarray(start))
  }
  res.writeHead(200).end(payload)
})

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'narator-model-check-'))
let n = 0
const fresh = () => path.join(dir, `model-${++n}.onnx.enc`)

async function main() {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/m`
  const request = (init: RequestInit) => fetch(url, init)
  const spec = (target: string) => ({ target, size: body.length, sha256: sha(body) })
  const reset = (m: Mode = 'ok') => {
    mode = m
    seen.length = 0
  }

  // Fresh download: written, verified, no .part left behind.
  reset()
  let target = fresh()
  let res = await fetchModelFile(spec(target), request)
  assert.deepEqual(res, { skipped: false, resumed: false })
  assert.ok(fs.readFileSync(target).equals(body))
  assert.equal(fs.existsSync(`${target}.part`), false)
  assert.deepEqual(seen, [undefined], 'a fresh download sends no Range')

  // Already complete and matching: nothing is requested at all.
  reset()
  res = await fetchModelFile(spec(target), request)
  assert.deepEqual(res, { skipped: true, resumed: false })
  assert.equal(seen.length, 0)

  // Complete size but wrong bytes (disk corruption / tampering): not trusted, fetched again.
  fs.writeFileSync(target, Buffer.alloc(body.length, 9))
  reset()
  res = await fetchModelFile(spec(target), request)
  assert.equal(res.skipped, false)
  assert.ok(fs.readFileSync(target).equals(body))

  // Resume: a .part of 1200 bytes continues from byte 1200, and the result is byte-identical.
  target = fresh()
  fs.writeFileSync(`${target}.part`, body.subarray(0, 1200))
  reset()
  const starts: number[] = []
  res = await fetchModelFile(spec(target), request, { onStart: (from) => starts.push(from) })
  assert.deepEqual(res, { skipped: false, resumed: true })
  assert.deepEqual(seen, ['bytes=1200-'])
  assert.deepEqual(starts, [1200])
  assert.ok(fs.readFileSync(target).equals(body))

  // A server that ignores Range (200, whole file) must not be appended to the .part.
  target = fresh()
  fs.writeFileSync(`${target}.part`, body.subarray(0, 1200))
  reset('ignore-range')
  res = await fetchModelFile(spec(target), request)
  assert.equal(res.resumed, false)
  assert.ok(fs.readFileSync(target).equals(body), 'the part was rewritten, not appended to')

  // A .part at/over the full size can never resume (the server would answer 416): it is dropped first.
  target = fresh()
  fs.writeFileSync(`${target}.part`, Buffer.concat([body, Buffer.from('extra')]))
  reset()
  res = await fetchModelFile(spec(target), request)
  assert.deepEqual(seen, [undefined], 'no Range for an unresumable part')
  assert.ok(fs.readFileSync(target).equals(body))

  // Checksum mismatch: the bad file is never installed and the part is removed so a retry starts clean.
  target = fresh()
  reset('corrupt')
  await assert.rejects(fetchModelFile(spec(target), request), /checksum mismatch/)
  assert.equal(fs.existsSync(target), false)
  assert.equal(fs.existsSync(`${target}.part`), false)

  // A stale .part that gets 416 is dropped and retried once from byte 0.
  target = fresh()
  fs.writeFileSync(`${target}.part`, body.subarray(0, 1200))
  reset('reject-range')
  res = await fetchModelFile(spec(target), request)
  assert.deepEqual(res, { skipped: false, resumed: false })
  assert.deepEqual(seen, ['bytes=1200-', undefined], '416 triggers exactly one clean retry')
  assert.ok(fs.readFileSync(target).equals(body))
  assert.equal(fs.existsSync(`${target}.part`), false)

  // HTTP failures surface with their status; a repeated 416 fails without looping, clearing the part.
  target = fresh()
  reset('status')
  statusCode = 500
  await assert.rejects(fetchModelFile(spec(target), request), /download failed: 500/)
  fs.writeFileSync(`${target}.part`, body.subarray(0, 10))
  seen.length = 0
  statusCode = 416
  await assert.rejects(fetchModelFile(spec(target), request), /download failed: 416/)
  assert.deepEqual(seen, ['bytes=10-', undefined], 'a second 416 stops after one retry')
  assert.equal(fs.existsSync(`${target}.part`), false, 'a 416 means the part is stale')

  server.close()
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('modelDownload.check.ts: all assertions passed')
}
main().catch((e) => {
  console.error(e)
  server.close()
  process.exit(1)
})

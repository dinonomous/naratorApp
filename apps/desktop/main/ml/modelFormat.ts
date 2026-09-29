// AES-256-GCM model encryption + key wrapping (docs/LICENSING.md §5.2, §7.4).
// Import-free except node:crypto/fs/fs-promises: `apps/api/scripts/publish-model.ts`
// imports this file by relative path (no packages/model-format — see the plan's
// "Two deviations" section), so it must resolve under plain Node with no bundler.
//
// .enc layout: magic "NRM1"(4) | iv(12) | GCM tag(16) | ciphertext. AAD is
// `modelAad(name, version)`, never stored — both sides derive it, which is what
// stops a file being swapped for another model or an older version.
import { createCipheriv, createDecipheriv, randomBytes, webcrypto } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'

const MAGIC = 'NRM1'
const HEADER_SIZE = 32 // 4 magic + 12 iv + 16 tag

export function modelAad(name: string, version: string): string {
  return `${name}@${version}`
}

function writeAsync(stream: NodeJS.WritableStream, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(chunk, (err) => (err ? reject(err) : resolve()))
  })
}

function endAsync(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.end((err?: Error | null) => (err ? reject(err) : resolve()))
  })
}

/** Streamed encrypt: peak memory is one chunk, not the whole file. */
export async function encryptModel(src: string, dst: string, key: Buffer, aad: string): Promise<void> {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(aad))

  const out = createWriteStream(dst)
  // The auth tag is only known after the last chunk, so the header goes out
  // with a placeholder tag now and gets patched by a positional write below.
  await writeAsync(out, Buffer.concat([Buffer.from(MAGIC, 'latin1'), iv, Buffer.alloc(16)]))

  for await (const chunk of createReadStream(src)) {
    await writeAsync(out, cipher.update(chunk as Buffer))
  }
  await writeAsync(out, cipher.final())
  await endAsync(out)

  const fh = await open(dst, 'r+')
  try {
    await fh.write(cipher.getAuthTag(), 0, 16, 16)
  } finally {
    await fh.close()
  }
}

/** Streamed decrypt, as sketched in docs/LICENSING.md §7.4. Throws on a bad
 * magic, wrong key, wrong AAD, or any tampered byte (GCM tag check in final()). */
export async function decryptModel(path: string, key: Buffer, aad: string): Promise<Buffer> {
  const fh = await open(path, 'r')
  const header = Buffer.alloc(HEADER_SIZE)
  await fh.read(header, 0, HEADER_SIZE, 0)
  await fh.close()
  if (header.subarray(0, 4).toString('latin1') !== MAGIC) {
    throw new Error(`${path}: not an NRM1 model`)
  }

  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(4, 16))
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(header.subarray(16, 32))

  const chunks: Buffer[] = []
  for await (const chunk of createReadStream(path, { start: HEADER_SIZE })) {
    chunks.push(decipher.update(chunk as Buffer))
  }
  chunks.push(decipher.final())
  return Buffer.concat(chunks)
}

const { subtle } = webcrypto

/**
 * Wraps a model's AES key under MODEL_KEY_MASTER. Uses WebCrypto (not
 * node:crypto's createCipheriv) because the API worker unwraps with the same
 * call on Cloudflare's runtime, which has no node:crypto — the two sides must
 * agree on one implementation. WebCrypto's AES-GCM encrypt() appends the tag
 * to the ciphertext, so the stored layout is base64(iv‖ciphertext‖tag).
 */
// A Buffer's backing ArrayBufferLike can be a SharedArrayBuffer, which
// WebCrypto's BufferSource type rejects; copy into a plain Uint8Array first.
const toArrayBuffer = (buf: Buffer) => new Uint8Array(buf)

export async function wrapKey(modelKey: Buffer, master: Buffer): Promise<string> {
  const masterKey = await subtle.importKey('raw', toArrayBuffer(master), 'AES-GCM', false, ['encrypt'])
  const iv = randomBytes(12)
  const ciphertext = await subtle.encrypt({ name: 'AES-GCM', iv }, masterKey, toArrayBuffer(modelKey))
  return Buffer.concat([iv, Buffer.from(ciphertext)]).toString('base64')
}

export async function unwrapKey(wrapped: string, master: Buffer): Promise<Buffer> {
  const raw = Buffer.from(wrapped, 'base64')
  const iv = raw.subarray(0, 12)
  const ciphertextAndTag = raw.subarray(12)
  const masterKey = await subtle.importKey('raw', toArrayBuffer(master), 'AES-GCM', false, ['decrypt'])
  const plaintext = await subtle.decrypt({ name: 'AES-GCM', iv }, masterKey, toArrayBuffer(ciphertextAndTag))
  return Buffer.from(plaintext)
}

import { readFile } from 'fs/promises'
import zlib from 'zlib'

export interface NpyArray {
  shape: number[]
  data: Float32Array
}

/**
 * Reads a numpy `.npz` file (a ZIP archive of named `.npy` arrays) with no
 * external dependency — validated against a reference implementation's own
 * `np.load()` output for `voices-v1.0.bin` (54 `<voice>.npy` entries, each
 * `(510, 1, 256)` float32, stored uncompressed). Handles DEFLATE too, in case
 * a future voices file compresses its entries; every entry in the one we ship
 * today is STORED.
 *
 * Pure — no Electron import — safe to use from a piscina worker thread.
 */
export async function readNpz(filePath: string): Promise<Map<string, NpyArray>> {
  const buf = await readFile(filePath)

  const eocdSig = 0x06054b50
  let eocd = -1
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === eocdSig) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error(`not a zip file: ${filePath}`)

  const entryCount = buf.readUInt16LE(eocd + 10)
  let cdOffset = buf.readUInt32LE(eocd + 16)

  const out = new Map<string, NpyArray>()
  for (let i = 0; i < entryCount; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error(`bad zip central directory entry in ${filePath}`)
    }
    const method = buf.readUInt16LE(cdOffset + 10)
    const compSize = buf.readUInt32LE(cdOffset + 20)
    const nameLen = buf.readUInt16LE(cdOffset + 28)
    const extraLen = buf.readUInt16LE(cdOffset + 32)
    const commentLen = buf.readUInt16LE(cdOffset + 34)
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42)
    const name = buf.toString('utf8', cdOffset + 46, cdOffset + 46 + nameLen)

    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26)
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen
    let data = buf.subarray(dataStart, dataStart + compSize)
    if (method === 8) {
      data = zlib.inflateRawSync(data)
    } else if (method !== 0) {
      throw new Error(`unsupported zip compression method ${method} for ${name}`)
    }

    if (name.endsWith('.npy')) {
      out.set(name.slice(0, -4), parseNpy(data))
    }
    cdOffset += 46 + nameLen + extraLen + commentLen
  }
  return out
}

function parseNpy(data: Buffer): NpyArray {
  if (data.toString('latin1', 0, 6) !== '\x93NUMPY') throw new Error('bad npy magic')
  const major = data[6]
  const headerLen = major >= 2 ? data.readUInt32LE(8) : data.readUInt16LE(8)
  const headerStart = major >= 2 ? 12 : 10
  const header = data.toString('latin1', headerStart, headerStart + headerLen)
  if (!/'descr':\s*'<f4'/.test(header)) throw new Error(`unexpected npy dtype: ${header}`)
  const shapeMatch = header.match(/'shape':\s*\(([^)]*)\)/)
  if (!shapeMatch) throw new Error(`no shape in npy header: ${header}`)
  const shape = shapeMatch[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number)
  const dataStart = headerStart + headerLen
  const floatCount = (data.length - dataStart) / 4
  const floats = new Float32Array(floatCount)
  for (let i = 0; i < floatCount; i++) floats[i] = data.readFloatLE(dataStart + i * 4)
  return { shape, data: floats }
}

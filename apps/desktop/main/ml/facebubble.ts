import { packCHW, resizeBilinear, type RawImage } from '../shared/media/rawImage'
import { decodeRfDetr, type FacebubbleClass, type FacebubbleDetections } from './rfdetrDecode'

/**
 * The facebubble forward pass, minus the session: one function for the piscina
 * worker AND tools/evals/facebubble-parity.ts, so the eval proves the code that
 * ships. Electron-free (rawImage only), unlike the worker around it.
 */
const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

/** The slice of ManagedSession / InferenceSession used here. */
interface SessionLike {
  inputNames: readonly string[]
  outputNames: readonly string[]
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown; dims: readonly number[] }>>
}

/** Square squash (no letterbox), x/255 then ImageNet mean/std, planar CHW — what the model was trained on. */
export async function facebubbleTensor(img: RawImage, size: number): Promise<Float32Array> {
  return packCHW(resizeBilinear(img, size, size), MEAN, STD)
}

export async function runFacebubble(
  session: SessionLike,
  makeTensor: (data: Float32Array, dims: number[]) => unknown,
  image: RawImage,
  size: number,
  thresholds: Record<FacebubbleClass, number>,
): Promise<FacebubbleDetections> {
  const tensor = makeTensor(await facebubbleTensor(image, size), [1, 3, size, size])
  const results = await session.run({ [session.inputNames[0]]: tensor })
  const { outputNames } = session
  const pick = (name: string, fallback: number) => results[outputNames.includes(name) ? name : outputNames[fallback]]
  const dets = pick('dets', 0)
  const labels = pick('labels', 1)
  return decodeRfDetr(
    { dets: { data: dets.data as Float32Array, dims: dets.dims }, labels: { data: labels.data as Float32Array, dims: labels.dims } },
    image.width,
    image.height,
    thresholds,
  )
}

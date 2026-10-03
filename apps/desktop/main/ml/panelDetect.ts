import { decodeYolox } from '../features/chunking/combine'
import { standardNms, type ScoredBox } from '../shared/media/panelGeometry'
import { yoloxTensor, type RawImage } from '../shared/media/rawImage'

/**
 * The panel-detector forward pass for ONE window, minus the session: shared by the (future) piscina worker and
 * tools/evals/{panel-parity,chunk-eval}.ts, so the evals run the code that ships. Electron-free, like facebubble.ts.
 * Boxes come back in `window` pixels, confidence-filtered and NMS'd; the cross-window combine is the caller's job.
 */

/** The slice of ManagedSession / InferenceSession used here. */
interface SessionLike {
  inputNames: readonly string[]
  outputNames: readonly string[]
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown; dims: readonly number[] }>>
}

export async function runPanelWindow(
  session: SessionLike,
  makeTensor: (data: Float32Array, dims: number[]) => unknown,
  window: RawImage,
  inputSize: readonly [number, number],
  conf: number,
  nmsIou: number,
): Promise<ScoredBox[]> {
  const [inH, inW] = inputSize
  const { data, r } = yoloxTensor(window, inH, inW)
  const results = await session.run({ [session.inputNames[0]]: makeTensor(data, [1, 3, inH, inW]) })
  const out = results[session.outputNames[0]]
  return standardNms(decodeYolox({ data: out.data as Float32Array, dims: out.dims as number[] }, r, conf), nmsIou)
}

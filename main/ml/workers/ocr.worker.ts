import Ocr, { type Line } from '@gutenye/ocr-node'

/**
 * Piscina worker for OCR — replaces Python's RapidOCR (`app/nodes/
 * panel_vision_node.py::_get_ocr()`) per the Phase 0 decision:
 * `@gutenye/ocr-node` (PP-OCRv4, same PaddleOCR lineage RapidOCR wraps) got
 * real panel crops right with no preprocessing, while `tesseract.js` failed
 * even on a clean isolated crop. No `workerData` needed — unlike the YOLO/
 * Kokoro workers, `Ocr.create()` resolves its own bundled models from
 * `@gutenye/ocr-models` without an explicit path.
 */

let ocrPromise: Promise<Ocr> | undefined
function getOcr(): Promise<Ocr> {
  if (!ocrPromise) ocrPromise = Ocr.create()
  return ocrPromise
}

export default async function recognize(imagePath: string): Promise<Line[]> {
  const ocr = await getOcr()
  return ocr.detect(imagePath)
}

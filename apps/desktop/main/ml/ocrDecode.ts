import dictionary from './ppocrv5EnDict.json'

/**
 * The pure half of reading text with the PP-OCR pair (detector + recognizer): CTC decode, the
 * detector's box un-shrink, and reading order. Import-free: the cleaning worker runs it and
 * tools/checks/textOnly.check.ts pins it.
 */
export interface OcrBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface OcrLine {
  box: OcrBox
  text: string
  confidence: number
}

/**
 * The recognizer's classes after the CTC blank (class 0): en_PP-OCRv5_mobile_rec's own character
 * list (`PostProcess.character_dict` in its inference.yml, kept verbatim in ppocrv5EnDict.json) plus
 * the space `use_space_char` appends. Code points, not UTF-16 units: the list has symbols outside
 * the BMP. The worker refuses a model whose class count disagrees, so another dictionary can never
 * be read as this one.
 */
export const OCR_CHARS: readonly string[] = [...Array.from(dictionary), ' ']

/** Greedy CTC: best class per step, repeats collapsed, blanks dropped. Confidence = mean over the non-blank steps. */
export function ctcDecode(
  data: ArrayLike<number>,
  steps: number,
  classes: number,
  chars: ArrayLike<string> = OCR_CHARS,
): { text: string; confidence: number } {
  let text = ''
  let sum = 0
  let n = 0
  let previous = 0
  for (let step = 0; step < steps; step++) {
    let max = -Infinity
    let second = -Infinity
    let winner = 0
    for (let c = 0; c < classes; c++) {
      const value = data[step * classes + c]
      if (value > max) {
        second = max
        max = value
        winner = c
      } else if (value > second) second = value
    }
    if (winner !== 0) {
      // Softmaxed exports give a probability; raw logits get the winner's margin over the runner-up.
      sum += max <= 1 ? max : 1 / (1 + Math.exp(second - max))
      n++
      if (winner !== previous) text += chars[winner - 1] ?? ''
    }
    previous = winner
  }
  return { text: text.replace(/\s+/g, ' ').trim(), confidence: n ? sum / n : 0 }
}

/**
 * The detector (DB) is trained on SHRUNK text regions, so a box cut straight from its map clips the
 * tops and tails of the letters. This is PaddleOCR's `unclip`: grow by area * ratio / perimeter.
 * The ratio is tuned to the detector: 1.2 for PP-OCRv5 mobile, whose regions are already most of the
 * letters' height. On 23 real caption panels 1.1-1.3 read 20 correctly; 0.5 cut the first letter off
 * lines ("T'S A URN-BASED RPG") and 1.5 reached into the lines above and below (18).
 */
export function unclip(box: OcrBox, width: number, height: number, ratio = 1.2): OcrBox {
  const w = box.x2 - box.x1
  const h = box.y2 - box.y1
  const d = Math.round((w * h * ratio) / (2 * (w + h)))
  return { x1: Math.max(0, box.x1 - d), y1: Math.max(0, box.y1 - d), x2: Math.min(width, box.x2 + d), y2: Math.min(height, box.y2 + d) }
}

/**
 * The detector's regions as whole lines. It splits a line wherever the word gap is wide, and each
 * piece read on its own loses the spaces and picks up half a neighbouring letter, so pieces that sit
 * on the same row and within 1.5 line-heights of each other are joined before they are read (a real
 * word gap measured 49px on 41px lettering; separate bubbles sit hundreds of pixels apart).
 */
export function mergeIntoLines(boxes: OcrBox[]): OcrBox[] {
  const lines: OcrBox[] = []
  for (const box of [...boxes].sort((a, b) => a.x1 - b.x1)) {
    const height = box.y2 - box.y1
    const line = lines.find((l) => {
      const shared = Math.min(l.y2, box.y2) - Math.max(l.y1, box.y1)
      return shared >= 0.5 * Math.min(l.y2 - l.y1, height) && box.x1 - l.x2 <= 1.5 * Math.max(l.y2 - l.y1, height)
    })
    if (!line) lines.push({ ...box })
    else {
      line.y1 = Math.min(line.y1, box.y1)
      line.x2 = Math.max(line.x2, box.x2)
      line.y2 = Math.max(line.y2, box.y2)
    }
  }
  return lines
}

/**
 * Lines in reading order, joined. `anchors` are the panel's bubble boxes: a bubble is read whole
 * before the next one, so two bubbles side by side do not interleave line by line.
 */
export function joinLines(lines: OcrLine[], anchors: OcrBox[] = []): string {
  const ordered = [...anchors].sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
  const group = (b: OcrBox) => {
    const cx = (b.x1 + b.x2) / 2
    const cy = (b.y1 + b.y2) / 2
    const i = ordered.findIndex((a) => cx >= a.x1 && cx < a.x2 && cy >= a.y1 && cy < a.y2)
    return i < 0 ? ordered.length : i
  }
  return [...lines]
    .sort((a, b) => {
      const byGroup = group(a.box) - group(b.box)
      if (byGroup) return byGroup
      // Same row when the centres are closer than half the shorter line: then left to right.
      const dy = (a.box.y1 + a.box.y2) / 2 - (b.box.y1 + b.box.y2) / 2
      const row = Math.min(a.box.y2 - a.box.y1, b.box.y2 - b.box.y1) / 2
      return Math.abs(dy) < row ? a.box.x1 - b.box.x1 : dy
    })
    .map((l) => l.text)
    .filter(Boolean)
    .join(' ')
}

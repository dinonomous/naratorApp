/**
 * Can local OCR replace the vision model's READING of the dialogue? Runs the app's reader (PP-OCRv5 detector +
 * English recognizer, the cleaning worker's read path) on panels Gemini already transcribed, keeps the lines
 * inside facebubble's bubble / text_free boxes, and scores them against Gemini's dialogue as a character error
 * rate. Gemini is a strong reference, not ground truth: read the worst examples before trusting a number.
 *
 *   pnpm eval:ocr-vision /path/to/COPY-of-app.db [panels=300]
 *
 * CPU only, one model pair, no paid call.
 */
import path from 'node:path'
import { InferenceSession } from 'onnxruntime-node'
import { openDb } from './panelCrops'
import { openStoredChapter } from './chapterSources'
import { textCandidateBoxes } from '../../main/features/cleaning/textMask'
import { joinLines, mergeIntoLines, unclip, type OcrBox, type OcrLine } from '../../main/ml/ocrDecode'
import { recognizeLine, textProbability } from '../../main/ml/ppocr'
import type { RawImage } from '../../main/shared/media/rawImage'

// textOnly.ts's rules, repeated: that file pulls in the DB layer.
const MIN_LINE_CONFIDENCE = 0.9
const isSpeck = (l: OcrLine) => l.text.length <= 2 && l.confidence < 0.5

const db = openDb()
const wanted = Number(process.argv[3] ?? 300)
const model = (name: string) => InferenceSession.create(path.join('resources', 'models', name), { executionProviders: ['cpu'] })

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}
const inside = (l: OcrLine, boxes: OcrBox[]) => {
  const cx = (l.box.x1 + l.box.x2) / 2
  const cy = (l.box.y1 + l.box.y2) / 2
  return boxes.some((b) => cx >= b.x1 && cx < b.x2 && cy >= b.y1 && cy < b.y2)
}

async function read(detector: InferenceSession, recognizer: InferenceSession, image: RawImage): Promise<OcrLine[]> {
  const probability = await textProbability(detector, image)
  const regions = textCandidateBoxes(probability, image.width, image.height).filter((r) => r.x2 - r.x1 >= 4 && r.y2 - r.y1 >= 4)
  const lines: OcrLine[] = []
  for (const line of mergeIntoLines(regions)) {
    const box = unclip(line, image.width, image.height)
    const { text, confidence } = await recognizeLine(recognizer, image, box)
    if (text) lines.push({ box, text, confidence })
  }
  return lines
}

type Row = { id: number; chapter_id: number; a: number; b: number; c: number; d: number; dialogue: string; slug: string }

async function main() {
  const all = db
    .prepare(
      `SELECT p.id, p.chapter_id, p.bbox_x1 a, p.bbox_y1 b, p.bbox_x2 c, p.bbox_y2 d, v.character_dialogue dialogue, ch.series_slug slug
       FROM panels p JOIN chapters ch ON ch.id = p.chapter_id
       JOIN vision_results v ON v.panel_id = p.id AND v.model = 'google/gemini-3.8-flash' AND v.extraction_failed = 0
        AND v.id = (SELECT max(id) FROM vision_results v2 WHERE v2.panel_id = p.id AND v2.model = v.model)
       WHERE coalesce(p.text_only, 0) = 0 AND v.character_dialogue LIKE '%"%'
         AND EXISTS (SELECT 1 FROM panel_bubbles b WHERE b.panel_id = p.id)
       ORDER BY p.id`,
    )
    .all() as Row[]
  const step = Math.max(1, all.length / wanted)
  const rows = Array.from({ length: Math.min(wanted, all.length) }, (_, i) => all[Math.floor(i * step)])
  console.log(`${all.length} panels with Gemini dialogue and detected boxes; scoring ${rows.length}`)

  const [detector, recognizer] = await Promise.all([model('ppocrv5_det.onnx'), model('ppocrv5_en_rec.onnx')])
  const boxesOf = db.prepare("SELECT x1, y1, x2, y2, kind FROM panel_bubbles WHERE panel_id = ? AND kind IN ('bubble', 'text_free')")
  const results: { id: number; slug: string; cer: number; sure: boolean; ocr: string; ref: string }[] = []
  let chapterId = -1
  let strip: Awaited<ReturnType<typeof openStoredChapter>> | null = null

  for (const r of rows) {
    if (r.chapter_id !== chapterId) {
      chapterId = r.chapter_id
      strip = await openStoredChapter(db, chapterId)
    }
    const image = await strip!.readRegion({ left: r.a, top: r.b, width: r.c - r.a, height: r.d - r.b })
    if (!image) continue
    const boxes = boxesOf.all(r.id) as (OcrBox & { kind: string })[]
    const lines = (await read(detector, recognizer, image)).filter((l) => !isSpeck(l) && inside(l, boxes))
    const ref = norm([...r.dialogue.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join(' '))
    const ocr = norm(
      joinLines(
        lines,
        boxes.filter((b) => b.kind === 'bubble'),
      ),
    )
    if (!ref) continue
    const sure = lines.length > 0 && lines.every((l) => l.confidence >= MIN_LINE_CONFIDENCE)
    results.push({ id: r.id, slug: r.slug, cer: levenshtein(ocr, ref) / ref.length, sure, ocr, ref })
    if (results.length % 25 === 0) console.log(`  ${results.length}/${rows.length}`)
  }

  const summary = (label: string, set: typeof results) => {
    if (!set.length) return console.log(`${label}: none`)
    const c = set.map((x) => x.cer).sort((a, b) => a - b)
    const share = (t: number) => `${Math.round((100 * c.filter((x) => x <= t).length) / c.length)}%`
    console.log(
      `${label.padEnd(30)} n=${String(set.length).padStart(4)}  median CER ${c[c.length >> 1].toFixed(3)}  <=5%: ${share(0.05)}  <=10%: ${share(0.1)}  <=25%: ${share(0.25)}`,
    )
  }
  console.log('')
  summary('all panels', results)
  summary(
    'OCR sure (every line >= 0.9)',
    results.filter((x) => x.sure),
  )
  summary(
    'OCR unsure',
    results.filter((x) => !x.sure),
  )
  for (const slug of [...new Set(results.map((x) => x.slug))])
    summary(
      `  ${slug.slice(0, 28)}`,
      results.filter((x) => x.slug === slug),
    )
  console.log('\nworst 10 (OCR | Gemini):')
  for (const x of [...results].sort((a, b) => b.cer - a.cer).slice(0, 10))
    console.log(
      `  panel ${x.id} CER ${x.cer.toFixed(2)}${x.sure ? ' sure' : ''}\n    ocr: ${x.ocr.slice(0, 140)}\n    ref: ${x.ref.slice(0, 140)}`,
    )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

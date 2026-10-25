/**
 * Plan 25 stage 0, the gate for the English subtitle aligner (parakeet-tdt_ctc-110m, CTC head, resources/models/
 * aligner-en/): on ~80 real narrated panels, how far are its word times from the truth, and how fast is it?
 *
 * Truth = Kokoro's own predicted phoneme durations (plan 21 stage 0): a SCRATCH copy of kokoro-v1.0.onnx with
 * `/encoder/Cast_output_0` added as an output (frames x 600 samples; audio stays bit-identical: verified 6/6 panels on 2026-10-25) mapped
 * to words through the phonemizer's word boundaries. That copy is eval-only and never goes in resources/.
 *
 *   python3 -c "import onnx; from onnx import helper as h; m=onnx.load('resources/models/kokoro-v1.0.onnx'); \
 *     m.graph.output.append(h.make_tensor_value_info('/encoder/Cast_output_0', 7, None)); onnx.save(m,'<scratch>/kokoro-dur.onnx')"
 *   KOKORO_DUR_MODEL=<scratch>/kokoro-dur.onnx pnpm eval:align-timing /path/to/COPY-of-app.db
 *
 * Free and local: Kokoro + the aligner on CPU, a COPY of app.db, no paid call, no electron.
 */
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { readNpz, type NpyArray } from '../../main/ml/npz'
import kokoroVocab from '../../main/ml/kokoroVocab.json'
import { ctcAlign } from '../../main/features/subtitles/align/ctc'
import { encodeWords, parseVocab, splitWords, wordTimings } from '../../main/features/subtitles/align/tokenize'
import { logMel } from '../../main/features/subtitles/align/features'
import { resample24kTo16k } from '../../main/features/subtitles/align/resample'
import alignerVocab from '../../main/features/subtitles/align/vocab.json'
import { SUBTITLES } from '../../main/features/subtitles/subtitles.config'
import { openDb } from './panelCrops'

// phonemizer's types need moduleResolution bundler; the evals compile as plain node
const { phonemize } = require('phonemizer') as { phonemize(text: string, lang: string): Promise<string[]> }

const TARGET_PANELS = 80
const MODELS = path.join('resources', 'models')
const FRAME_SEC = 0.08 // 10 ms mel hop x 8 subsampling
const KOKORO_SR = 24000
const SAMPLES_PER_DUR_FRAME = 600
const MAX_PHONEMES = 510
const VOCAB = kokoroVocab as Record<string, number>
const PUNCT_RUN = /(\s*[;:,.!?¡¿—…"“”()[\]{}]+\s*)+/g // the kokoro worker's own, verbatim
const PUNCT_CHARS = /[;:,.!?¡¿—…"“”()[\]{}]/g

// ---- Kokoro with durations ------------------------------------------------------------------

interface Item {
  ch: string
  /** Index into `groups` (the phonemizer's space-separated word), -1 for punctuation and spaces. */
  g: number
}

const bare = (ph: string) => ph.replace(/[ˈˌː\s]/g, '').length // stress and length marks differ between a word alone and in a phrase

/**
 * The worker's phonemizeKeepingPunctuation, but remembering which text words every phoneme belongs to. espeak
 * fuses short function words into the next ("on the" -> "ɔnðə"), so a phonemizer word is 1+ text words: a monotone
 * partition that matches phoneme counts word by word (DP). In a fused group only the first word's start and the
 * last word's end are exact, so only those are scored. `{skip}` = no trustworthy mapping.
 */
async function phonemizeWithWords(text: string): Promise<{ phonemes: string; items: Item[]; groups: number[][] } | { skip: string }> {
  const words = splitWords(text)
  const cores = words.map((w) => w.replace(PUNCT_CHARS, ''))
  const spoken = cores.map((c, i) => (c ? i : -1)).filter((i) => i >= 0)
  const parts: { punct: boolean; text: string }[] = []
  let last = 0
  for (const m of text.matchAll(PUNCT_RUN)) {
    if (m.index! > last) parts.push({ punct: false, text: text.slice(last, m.index) })
    if (m[0].length > 0) parts.push({ punct: true, text: m[0] })
    last = m.index! + m[0].length
  }
  if (last < text.length) parts.push({ punct: false, text: text.slice(last) })

  let nextSpoken = 0
  const items: Item[] = []
  const groups: number[][] = [] // global group id -> the text words it holds
  for (const p of parts) {
    if (p.punct) {
      for (const ch of p.text) items.push({ ch, g: -1 })
      continue
    }
    const pws = splitWords(p.text)
    const raw = (await phonemize(p.text, 'en-us')).join(' ').split(' ')
    const wl: { wi: number; len: number }[] = []
    for (const pw of pws) {
      const wi = spoken[nextSpoken++]
      if (wi === undefined || cores[wi] !== pw) return { skip: 'word mapping' }
      const len = bare((await phonemize(pw, 'en-us')).join(''))
      if (len > 0) wl.push({ wi, len })
    }
    const gl = raw.map((g) => bare(g))
    const real = gl.map((l, i) => (l > 0 ? i : -1)).filter((i) => i >= 0)
    const G = real.length
    const W = wl.length
    // dp[g][w]: cheapest way for the first g phonemizer words to hold the first w text words
    const dp = Array.from({ length: G + 1 }, () => new Array<number>(W + 1).fill(Infinity))
    const from = Array.from({ length: G + 1 }, () => new Array<number>(W + 1).fill(0))
    dp[0][0] = 0
    for (let g = 1; g <= G; g++)
      for (let w = g; w <= W; w++) {
        let sum = 0
        for (let w0 = w - 1; w0 >= g - 1; w0--) {
          sum += wl[w0].len
          const c = dp[g - 1][w0] + Math.abs(gl[real[g - 1]] - sum)
          if (c < dp[g][w]) ((dp[g][w] = c), (from[g][w] = w0))
        }
      }
    if (!Number.isFinite(dp[G][W]) || dp[G][W] > G) return { skip: 'phoneme-word count' }
    const runs: number[][] = new Array(G) // which text words each phonemizer word holds
    for (let g = G, w = W; g >= 1; g--) {
      runs[g - 1] = wl.slice(from[g][w], w).map((x) => x.wi)
      w = from[g][w]
    }
    const gid = new Map<number, number>() // index in raw -> global group id
    real.forEach((ri, k) => (gid.set(ri, groups.length), groups.push(runs[k])))
    raw.forEach((g, gi) => {
      if (gi > 0) items.push({ ch: ' ', g: -1 })
      for (const ch of g) items.push({ ch, g: gid.get(gi) ?? -1 })
    })
  }
  if (nextSpoken !== spoken.length) return { skip: 'word mapping' }
  const kept = items.filter((it) => it.ch in VOCAB)
  while (kept.length && /\s/.test(kept[0].ch)) kept.shift()
  while (kept.length && /\s/.test(kept[kept.length - 1].ch)) kept.pop()
  return { phonemes: kept.map((k) => k.ch).join(''), items: kept, groups }
}

function blendedStyle(v1: NpyArray, v2: NpyArray, tension: number, tokenCount: number): Float32Array {
  const w = Math.max(0, Math.min(1, tension))
  const off = tokenCount * 256
  const out = new Float32Array(256)
  for (let i = 0; i < 256; i++) out[i] = (1 - w) * v1.data[off + i] + w * v2.data[off + i]
  return out
}

// ---- helpers ---------------------------------------------------------------------------------

const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : NaN
}
const ms = (x: number) => (x * 1000).toFixed(0).padStart(5)

interface Row {
  panelId: number
  series: string
  text: string
}

function pickPanels(db: ReturnType<typeof openDb>): Row[] {
  const rows = db
    .prepare(
      `SELECT n.panel_id AS panelId, c.series_slug AS series, n.text, n.voice_speed AS speed, n.voice_tension AS tension
         FROM narration_results n JOIN panels p ON p.id = n.panel_id JOIN chapters c ON c.id = p.chapter_id
        WHERE n.id = (SELECT MAX(id) FROM narration_results x WHERE x.panel_id = n.panel_id) AND length(n.text) >= 20`,
    )
    .all() as (Row & { speed: number | null; tension: number | null })[]
  const bySeries = new Map<string, typeof rows>()
  for (const r of rows) bySeries.set(r.series, [...(bySeries.get(r.series) ?? []), r])
  const quota = Math.ceil(TARGET_PANELS / bySeries.size)
  const picked: typeof rows = []
  for (const list of bySeries.values()) {
    list.sort((a, b) => a.text.length - b.text.length)
    const n = Math.min(quota, list.length)
    for (let k = 0; k < n; k++) picked.push(list[Math.floor(((k + 0.5) * list.length) / n)]) // evenly over the length range
  }
  return picked
}

// ---- main -------------------------------------------------------------------------------------

async function main() {
  const durModel = process.env.KOKORO_DUR_MODEL
  if (!durModel || !fs.existsSync(durModel))
    throw new Error('set KOKORO_DUR_MODEL to the scratch kokoro-v1.0.onnx with /encoder/Cast_output_0 as an output (see header)')
  const db = openDb()
  const rows = pickPanels(db) as (Row & { speed: number | null; tension: number | null })[]
  const cpu = { executionProviders: ['cpu'] }
  const [kDur, voices] = await Promise.all([InferenceSession.create(durModel, cpu), readNpz(path.join(MODELS, 'voices-v1.0.bin'))])
  const vocab = parseVocab(alignerVocab)
  // The shipped model only: two ONNX-heavy evals at once ran this 26 GB machine out of memory (2026-10-25).
  const MODEL = 'aligner_en_int8.onnx'
  const aligner = await InferenceSession.create(path.join(MODELS, MODEL), cpu)
  const v1 = voices.get('am_adam')!
  const v2 = voices.get('am_michael')!

  type Err = { panel: number; word: string; start: number | null; end: number | null }
  const errs: Err[] = []
  let truthWords = 0
  let covered = 0
  let runSec = 0
  let audioSec = 0
  let featSec = 0
  const skipped: Record<string, number> = {}
  const panelStats: { id: number; text: string; mean: number; worst: Err }[] = []
  let used = 0

  for (const row of rows) {
    const ph = await phonemizeWithWords(row.text)
    if ('skip' in ph) {
      skipped[ph.skip] = (skipped[ph.skip] ?? 0) + 1
      continue
    }
    if (ph.phonemes.length > MAX_PHONEMES) {
      skipped['over 510 phonemes'] = (skipped['over 510 phonemes'] ?? 0) + 1
      continue
    }
    const ids = [...ph.phonemes].map((c) => VOCAB[c])
    const feeds = {
      tokens: new Tensor('int64', new BigInt64Array([0n, ...ids.map(BigInt), 0n]), [1, ids.length + 2]),
      style: new Tensor('float32', blendedStyle(v1, v2, row.tension ?? 0.3, ids.length), [1, 256]),
      speed: new Tensor('float32', new Float32Array([row.speed ?? 1]), [1]),
    }
    const out = await kDur.run(feeds)
    const audio = Float32Array.from(out['audio'].data as Float32Array)
    const dur = Array.from(out['/encoder/Cast_output_0'].data as BigInt64Array, Number)
    if (dur.length !== ids.length + 2 || dur.reduce((a, b) => a + b, 0) * SAMPLES_PER_DUR_FRAME !== audio.length) {
      skipped['duration/sample mismatch'] = (skipped['duration/sample mismatch'] ?? 0) + 1
      continue
    }

    // truth: a word's start is its first phoneme's, its end the last one's (null = inside a fused group, not exact)
    const words = splitWords(row.text)
    const groupSpan = new Map<number, { start: number; end: number }>()
    let cum = dur[0]
    ph.items.forEach((it, i) => {
      const s = cum
      cum += dur[i + 1]
      if (it.g < 0) return
      const sp = groupSpan.get(it.g)
      groupSpan.set(it.g, {
        start: sp ? sp.start : (s * SAMPLES_PER_DUR_FRAME) / KOKORO_SR,
        end: (cum * SAMPLES_PER_DUR_FRAME) / KOKORO_SR,
      })
    })
    const gt = new Map<number, { start: number | null; end: number | null }>()
    ph.groups.forEach((ws, gid) => {
      const sp = groupSpan.get(gid)
      if (!sp) return
      ws.forEach((wi, k) => {
        const e = gt.get(wi) ?? { start: null, end: null }
        if (k === 0) e.start = sp.start
        if (k === ws.length - 1) e.end = sp.end
        gt.set(wi, e)
      })
    })

    // the aligner, on the same audio
    const wav = resample24kTo16k(audio)
    // ALIGN_DUMP=<prefix>: the first panel's 24 kHz audio (.f32) and text (.txt), to try the real worker on
    if (process.env.ALIGN_DUMP && used === 0)
      (fs.writeFileSync(`${process.env.ALIGN_DUMP}.f32`, Buffer.from(audio.buffer)),
        fs.writeFileSync(`${process.env.ALIGN_DUMP}.txt`, row.text))
    const t0 = performance.now()
    const { feats, T } = logMel(wav)
    featSec += (performance.now() - t0) / 1000
    audioSec += wav.length / 16000
    const worstOfPanel: Err[] = []
    const r0 = performance.now()
    const lp = (await aligner.run({ features: new Tensor('float32', feats, [1, T, 80]) })).logprobs
    runSec += (performance.now() - r0) / 1000
    const [, Tout, V] = lp.dims as number[]
    const enc = encodeWords(vocab, words)
    const spans = ctcAlign(lp.data as Float32Array, Tout, V, enc.ids, vocab.blank, FRAME_SEC)
    if (!spans) skipped['aligner infeasible'] = (skipped['aligner infeasible'] ?? 0) + 1
    const timed = spans ? wordTimings(vocab, words, enc.word, enc.ids, spans) : []
    for (const [wi, g] of gt) {
      if (g.start !== null) truthWords++
      if (!spans || !enc.word.includes(wi)) continue
      if (g.start !== null) covered++
      const e = {
        panel: row.panelId,
        word: words[wi],
        start: g.start === null ? null : timed[wi].start - g.start,
        end: g.end === null ? null : timed[wi].end - g.end,
      }
      errs.push(e)
      worstOfPanel.push(e)
    }
    if (worstOfPanel.some((e) => e.start !== null)) {
      const starts = worstOfPanel.filter((e) => e.start !== null)
      const mean = starts.reduce((a, e) => a + Math.abs(e.start!), 0) / starts.length
      panelStats.push({
        id: row.panelId,
        text: row.text,
        mean,
        worst: starts.reduce((a, e) => (Math.abs(e.start!) > Math.abs(a.start!) ? e : a)),
      })
    }
    used++
  }

  console.log(
    `\npanels: ${used} of ${rows.length} picked (${[...new Set(rows.map((r) => r.series))].length} series), ${audioSec.toFixed(0)} s of audio, ${truthWords} truth words`,
  )
  console.log(`skipped: ${JSON.stringify(skipped)}`)
  console.log(`\nerror = aligner - truth, in ms (|.| for median/p90/max; "bias" = signed median)`)
  console.log('variant'.padEnd(26), '        START ms                      |        END ms                 | coverage')
  console.log(''.padEnd(26), ' median   p90   max  bias       |  median   p90   max  bias      |')
  // the same errors with the adapter's constant (subtitles.config.ts) taken off every start
  const shifted = errs.map((e) => ({ ...e, start: e.start === null ? null : e.start - SUBTITLES.startOffsetSec }))
  for (const [key, list] of [
    [MODEL, errs],
    [`${MODEL} -${SUBTITLES.startOffsetSec * 1000}ms`, shifted],
  ] as const) {
    const s = list.flatMap((e) => (e.start === null ? [] : [e.start]))
    const e = list.flatMap((x) => (x.end === null ? [] : [x.end]))
    const a = (xs: number[]) => xs.map(Math.abs)
    console.log(
      key.padEnd(26),
      ms(pct(a(s), 0.5)),
      ms(pct(a(s), 0.9)),
      ms(Math.max(...a(s))),
      ms(pct(s, 0.5)),
      '      |',
      ms(pct(a(e), 0.5)),
      ms(pct(a(e), 0.9)),
      ms(Math.max(...a(e))),
      ms(pct(e, 0.5)),
      '     |',
      `${((100 * covered) / truthWords).toFixed(1)}%`,
    )
  }
  console.log(
    `\nspeed (${audioSec.toFixed(0)} s of audio): mel features ${(audioSec / featSec).toFixed(0)}x realtime; encoder run() ${(audioSec / runSec).toFixed(0)}x realtime on ${require('node:os').cpus().length} cores`,
  )
  console.log('\nworst 5 panels by mean |start error|:')
  for (const p of panelStats.sort((x, y) => y.mean - x.mean).slice(0, 5)) {
    console.log(
      `  panel ${p.id}: mean ${(p.mean * 1000).toFixed(0)} ms; worst word "${p.worst.word}" start ${(p.worst.start! * 1000).toFixed(0)} ms, end ${p.worst.end === null ? 'n/a' : (p.worst.end * 1000).toFixed(0)} ms\n    ${p.text.slice(0, 150).replace(/\s+/g, ' ')}`,
    )
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

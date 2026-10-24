/**
 * Self-check for kokoro.worker.ts's PUNCT_RUN split.
 *
 * Run:  node tools/checks/ttsPunct.check.mjs (part of pnpm check)
 *
 * Plain ESM JS rather than TS-with-a-build-step, for two reasons: it imports no
 * project module (it reads the regex out of the worker source as text), and
 * `phonemizer` is an emscripten bundle that throws when `require`d, so the
 * compile-to-CJS route the other check uses doesn't work here.
 *
 * The regex is read from the source rather than imported because the worker
 * destructures piscina's `workerData` at module load and throws outside a pool.
 * Reading it keeps this honest: it exercises the literal that actually ships,
 * through the real phonemizer, instead of asserting on a copy that can drift.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { phonemize } from 'phonemizer'

const here = path.dirname(fileURLToPath(import.meta.url))
const workerSrc = fs.readFileSync(path.join(here, '../../main/ml/workers/kokoro.worker.ts'), 'utf-8')
const literal = /^const PUNCT_RUN = (\/.+\/[a-z]*)$/m.exec(workerSrc)
assert.ok(literal, 'could not find the PUNCT_RUN literal in kokoro.worker.ts')

const raw = literal[1]
const lastSlash = raw.lastIndexOf('/')
const PUNCT_RUN = new RegExp(raw.slice(1, lastSlash), raw.slice(lastSlash + 1))

/** Mirrors phonemizeLikePython's split / phonemize / reinsert-verbatim. */
async function phonemizeSplit(text) {
  const parts = []
  let last = 0
  for (const m of text.matchAll(PUNCT_RUN)) {
    if (m.index > last) parts.push({ punct: false, text: text.slice(last, m.index) })
    parts.push({ punct: true, text: m[0] })
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push({ punct: false, text: text.slice(last) })
  const out = await Promise.all(parts.map(async (p) => (p.punct ? p.text : (await phonemize(p.text, 'en-us')).join(' '))))
  return out.join('')
}

// `ˈɛs` is the letter S read aloud ("ess"). Splitting on the apostrophe stranded
// the "s" of every possessive/contraction as its own word and produced exactly
// that — "the boy ESS head". It must never come from an apostrophe-s.
for (const text of [
  "Angelini's demands are simple.",
  'the boy\u2019s head', // curly apostrophe — the model emits these too
  "he's here",
  "It's the nanny's job, isn't it?",
]) {
  const got = await phonemizeSplit(text)
  assert.ok(!got.includes('ˈɛs'), `"${text}" read the apostrophe-s as the letter S:\n  ${got}`)
}

// Punctuation that IS in kokoro's vocab must still survive the split — carrying
// it through is the whole reason this reinsert-verbatim path exists.
const withPunct = await phonemizeSplit('She stops. He waits, then— nothing…')
for (const ch of ['.', ',', '—', '…']) {
  assert.ok(withPunct.includes(ch), `punctuation ${ch} was lost: ${withPunct}`)
}

console.log('ttsPunct.check.mjs: all assertions passed')

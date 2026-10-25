/**
 * The aligner's input features in plain TS, matching transformers' ParakeetFeatureExtractor (and NeMo's
 * AudioToMelSpectrogramPreprocessor): 16 kHz mono -> pre-emphasis 0.97 -> centred STFT (n_fft 512, hann 400, hop 160,
 * zero padding) -> power -> 80 slaney mel -> ln(x + 2^-24) -> per-feature mean/std over the utterance.
 * Pure and import-free (tools/checks run it). The mel filters are computed (librosa's slaney, fmin 0, fmax 8000), equal to
 * the exported mel_filters.f32 to 1e-9.
 */
const N_FFT = 512
const WIN = 400
const HOP = 160
const BINS = N_FFT / 2 + 1
const MELS = 80
export const FEATURE_RATE = 16000

const cosT = new Float64Array(N_FFT / 2)
const sinT = new Float64Array(N_FFT / 2)
for (let i = 0; i < N_FFT / 2; i++) ((cosT[i] = Math.cos((2 * Math.PI * i) / N_FFT)), (sinT[i] = -Math.sin((2 * Math.PI * i) / N_FFT)))
const rev = new Uint16Array(N_FFT)
for (let i = 0; i < N_FFT; i++) {
  let r = 0
  for (let b = 0; b < 9; b++) if (i & (1 << b)) r |= 1 << (8 - b)
  rev[i] = r
}
// torch.hann_window(400, periodic=False) centred in the 512 frame
const window = new Float64Array(N_FFT)
for (let n = 0; n < WIN; n++) window[(N_FFT - WIN) / 2 + n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (WIN - 1))

/** In-place radix-2 FFT of a real frame; leaves |X|^2 of bins 0..256 in `power`. */
function powerSpectrum(re: Float64Array, im: Float64Array, power: Float64Array) {
  for (let i = 0; i < N_FFT; i++) {
    const j = rev[i]
    if (j > i) [re[i], re[j]] = [re[j], re[i]]
  }
  for (let size = 2; size <= N_FFT; size <<= 1) {
    const half = size >> 1
    const step = N_FFT / size
    for (let start = 0; start < N_FFT; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cosT[k * step]
        const wi = sinT[k * step]
        const a = start + k
        const b = a + half
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
  for (let k = 0; k < BINS; k++) power[k] = re[k] * re[k] + im[k] * im[k]
}

const hzToMel = (f: number) => (f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27))
const melToHz = (m: number) => (m < 15 ? m * (200 / 3) : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)))

/** librosa.filters.mel(sr=16000, n_fft=512, n_mels=80, fmin=0, fmax=8000), slaney scale and area norm. Row-major [80 x 257]. */
export function melFilters(): Float32Array {
  const edges = Array.from({ length: MELS + 2 }, (_, i) => melToHz((hzToMel(8000) * i) / (MELS + 1)))
  const out = new Float32Array(MELS * BINS)
  for (let m = 0; m < MELS; m++) {
    const [lo, mid, hi] = [edges[m], edges[m + 1], edges[m + 2]]
    for (let k = 0; k < BINS; k++) {
      const f = (k * FEATURE_RATE) / N_FFT
      out[m * BINS + k] = (Math.max(0, Math.min((f - lo) / (mid - lo), (hi - f) / (hi - mid))) * 2) / (hi - lo)
    }
  }
  return out
}

const mel = melFilters()

/** Row-major [T x 80], T = floor(N / 160) (the extractor's own length for a single utterance). */
export function logMel(samples: Float32Array): { feats: Float32Array; T: number } {
  const n = samples.length
  const T = Math.floor(n / HOP)
  const padded = new Float64Array(n + N_FFT)
  for (let i = 0; i < n; i++) padded[N_FFT / 2 + i] = i === 0 ? samples[0] : samples[i] - 0.97 * samples[i - 1]
  const feats = new Float32Array(T * MELS)
  const re = new Float64Array(N_FFT)
  const im = new Float64Array(N_FFT)
  const power = new Float64Array(BINS)
  for (let f = 0; f < T; f++) {
    for (let i = 0; i < N_FFT; i++) ((re[i] = padded[f * HOP + i] * window[i]), (im[i] = 0))
    powerSpectrum(re, im, power)
    for (let m = 0; m < MELS; m++) {
      let acc = 0
      for (let k = 0; k < BINS; k++) acc += mel[m * BINS + k] * power[k]
      feats[f * MELS + m] = Math.log(acc + 2 ** -24)
    }
  }
  for (let m = 0; m < MELS; m++) {
    let mean = 0
    for (let f = 0; f < T; f++) mean += feats[f * MELS + m]
    mean /= T
    let v = 0
    for (let f = 0; f < T; f++) v += (feats[f * MELS + m] - mean) ** 2
    const std = Math.sqrt(v / (T - 1))
    for (let f = 0; f < T; f++) feats[f * MELS + m] = (feats[f * MELS + m] - mean) / (std + 1e-5)
  }
  return { feats, T }
}

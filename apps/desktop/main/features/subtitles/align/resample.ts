/**
 * 24 kHz -> 16 kHz (ratio 2/3) by a polyphase windowed sinc. Pure and import-free (tools/checks run it).
 * Output sample m sits at input position 1.5 m, so the fractional phase is only ever 0 or .5: two kernels, no per-tap trig.
 * The low-pass cuts at 7.6 kHz (Blackman, 2 x 32 taps), so 10 kHz and above (which would alias into the band) is gone.
 */
const HALF = 32
const CUTOFF = 7600 / 24000 // cycles per input sample

function kernel(frac: number): Float64Array {
  const k = new Float64Array(2 * HALF)
  let sum = 0
  for (let i = 0; i < 2 * HALF; i++) {
    const x = i - HALF + 1 - frac // tap offset from the output position
    const sinc = x === 0 ? 2 * CUTOFF : Math.sin(2 * Math.PI * CUTOFF * x) / (Math.PI * x)
    const u = (x + HALF) / (2 * HALF)
    const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u)
    sum += k[i] = sinc * win
  }
  return k.map((v) => v / sum) // unity gain at DC
}

const KERNELS = [kernel(0), kernel(0.5)]

export function resample24kTo16k(x: Float32Array): Float32Array {
  const out = new Float32Array(Math.floor((x.length * 2) / 3))
  for (let m = 0; m < out.length; m++) {
    const base = Math.floor(1.5 * m) - HALF + 1
    const k = KERNELS[m & 1]
    let acc = 0
    for (let i = Math.max(0, -base); i < 2 * HALF && base + i < x.length; i++) acc += k[i] * x[base + i]
    out[m] = acc
  }
  return out
}

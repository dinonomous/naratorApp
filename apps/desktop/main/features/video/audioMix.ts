/**
 * The chapter's audio layers — SFX, ambience, music beds — and how they sum with
 * the narration. Pure and import-free: two backends consume it, `mixFilterGraph`
 * for the render and `layersAt`/`gainAt` for the editor's <audio> scheduling.
 *
 * Placement is in ABSOLUTE chapter seconds, which is what makes these layers
 * rather than per-panel attachments: a sound may cross a cut, which the per-clip
 * render (one ffmpeg run per panel) cannot express. So the mix happens once,
 * after the concat, over the whole chapter.
 */

/** Sample rate of every delivered video's audio (Hz): the clips, the joins and the mix all land on it. */
export const OUTPUT_AUDIO_RATE = 44100

/** One placed sound. `track` is the editor's row and does not affect the mix. */
export interface AudioLayerClip {
  id: number
  start: number
  /** Source length in seconds; null while it is still unknown. */
  duration: number | null
  /** How much to play, from `offset`. null = the whole file. A cue is rarely a file's length. */
  length: number | null
  /** Where playback starts inside the file — past a music track's silent lead-in. */
  offset: number
  /** Region to repeat when the cue outlasts the file; stops before the track's tail silence. */
  loopSeconds: number | null
  /** Fade in AND out, in seconds. 0 = hard edges, which is right for an SFX hit. */
  fade: number
  /** Linear multiplier, 1 = as recorded. */
  gain: number
  track: number
  label: string | null
}

export const MAX_GAIN = 4
/** Drawn width for a layer whose duration hasn't been probed yet. */
export const UNKNOWN_LAYER_SECONDS = 2

/** How long the layer occupies the timeline. */
export function layerDuration(layer: AudioLayerClip): number {
  return layer.length ?? layer.duration ?? UNKNOWN_LAYER_SECONDS
}

/**
 * Level at chapter time `t`, fades applied; 0 when silent. ffmpeg gets `afade`
 * below, the preview multiplies its element's volume by this — both linear
 * ramps over the same window, so monitor and export match.
 */
export function gainAt(layer: AudioLayerClip, t: number): number {
  const length = layerDuration(layer)
  const into = t - layer.start
  if (into < 0 || into >= length) return 0

  const fade = fadeFor(layer, length)
  if (fade <= 0) return layer.gain
  if (into < fade) return layer.gain * (into / fade)
  const remaining = length - into
  if (remaining < fade) return layer.gain * (remaining / fade)
  return layer.gain
}

/** Never more than half the cue, or the in and out ramps overlap. */
function fadeFor(layer: AudioLayerClip, length: number): number {
  return layer.fade > 0 ? Math.min(layer.fade, length / 2) : 0
}

export function layerEnd(layer: AudioLayerClip): number {
  return layer.start + layerDuration(layer)
}

/** Position inside the file at chapter time `t`, wrapped when the layer loops. */
export function sourceTimeAt(layer: AudioLayerClip, t: number): number {
  const into = Math.max(0, t - layer.start)
  if (layer.loopSeconds !== null && layer.loopSeconds > 0) return layer.offset + (into % layer.loopSeconds)
  return layer.offset + into
}

/** Layers sounding at `t`, each with how far into its own file it should be. */
export function layersAt(layers: AudioLayerClip[], t: number): Array<{ layer: AudioLayerClip; offset: number }> {
  const out: Array<{ layer: AudioLayerClip; offset: number }> = []
  for (const layer of layers) {
    if (t >= layer.start && t < layerEnd(layer)) out.push({ layer, offset: sourceTimeAt(layer, t) })
  }
  return out
}

/** How long the audio runs, layers included — a sound may outlast the picture. */
export function mixDuration(narrationDuration: number, layers: AudioLayerClip[]): number {
  return layers.reduce((max, l) => Math.max(max, layerEnd(l)), narrationDuration)
}

/** Highest track index in use, so the editor knows how many rows to draw. */
export function trackCount(layers: AudioLayerClip[]): number {
  return layers.reduce((max, l) => Math.max(max, l.track + 1), 1)
}

/** Layers duck under the narration: `sidechaincompress` keyed by input 0. */
export interface DuckSpec {
  /** Linear level of the narration (0..1) above which the layers are pulled down. */
  threshold: number
  ratio: number
  attackMs: number
  releaseMs: number
}

export interface MixOptions {
  /** Pull the layers down while the narration speaks. Off (undefined) = the long video's plain sum. */
  duck?: DuckSpec
  /** The layers get louder by `db` from `atSeconds` on (a short's music after its drop). */
  gainStep?: { atSeconds: number; db: number }
}

/**
 * Sums the concatenated narration (input 0) with every layer (input `i + 1`, in
 * the order given — a mismatch plays the wrong sound).
 *
 * `normalize=0` is load-bearing: amix's default divides by the input count, so
 * one quiet SFX would halve the narration. amix runs to its longest input, so
 * the caller passes `-shortest` to end the file at the picture.
 *
 * With `options`, the layers are summed on their own first (the bed), optionally stepped up at a time, ducked
 * under the narration, and only then joined to it. The narration (input 0) must run the whole length: the
 * compressor ends with its shorter input. Without options the output is exactly what it was before they existed.
 */
export function mixFilterGraph(layers: AudioLayerClip[], options: MixOptions = {}): string | null {
  if (layers.length === 0) return null

  const parts = layers.map((layer, i) => {
    const input = i + 1
    const delayMs = Math.max(0, Math.round(layer.start * 1000))
    const steps: string[] = []

    // Crop, loop and fade run on the source's own timeline — BEFORE adelay
    // moves it into chapter time.
    const length = layer.length ?? layer.duration
    if (layer.loopSeconds !== null && layer.loopSeconds > 0) {
      // atrim keeps the source's PTS (adelay would add to it), hence asetpts.
      // aformat pins the rate because aloop counts SAMPLES, not seconds.
      steps.push(`atrim=${sec(layer.offset)}:${sec(layer.offset + layer.loopSeconds)}`)
      steps.push('asetpts=N/SR/TB')
      steps.push(`aformat=sample_rates=${LOOP_SAMPLE_RATE}`)
      steps.push(`aloop=loop=-1:size=${Math.round(layer.loopSeconds * LOOP_SAMPLE_RATE)}`)
      if (length !== null) steps.push(`atrim=0:${sec(length)}`)
    } else if (layer.offset > 0) {
      steps.push(`atrim=${sec(layer.offset)}${length !== null ? `:${sec(layer.offset + length)}` : ''}`)
      steps.push('asetpts=N/SR/TB')
    } else if (layer.length !== null) {
      steps.push(`atrim=0:${sec(layer.length)}`)
    }
    const fade = length !== null ? fadeFor(layer, length) : 0
    if (fade > 0) {
      steps.push(`afade=t=in:st=0:d=${sec(fade)}`)
      steps.push(`afade=t=out:st=${sec(length! - fade)}:d=${sec(fade)}`)
    }

    steps.push(`adelay=${delayMs}:all=1`)
    if (layer.gain !== 1) steps.push(`volume=${layer.gain}`)
    return `[${input}:a]${steps.join(',')}[l${i}]`
  })

  if (!options.duck && !options.gainStep) {
    const inputs = ['[0:a]', ...layers.map((_, i) => `[l${i}]`)].join('')
    parts.push(`${inputs}amix=inputs=${layers.length + 1}:normalize=0:dropout_transition=0[aout]`)
    return parts.join(';')
  }

  // The bed: every layer summed, then stepped up.
  let bed = '[l0]'
  if (layers.length > 1) {
    parts.push(`${layers.map((_, i) => `[l${i}]`).join('')}amix=inputs=${layers.length}:normalize=0:dropout_transition=0[bed]`)
    bed = '[bed]'
  }
  const { gainStep, duck } = options
  if (gainStep) {
    parts.push(`${bed}volume='if(lt(t,${sec(gainStep.atSeconds)}),1,${dbToLinear(gainStep.db)})':eval=frame[stepped]`)
    bed = '[stepped]'
  }
  if (duck) {
    // The narration is mono 24 kHz, the music stereo 44.1: the compressor wants one format on both inputs.
    parts.push(`[0:a]aformat=sample_rates=${OUTPUT_AUDIO_RATE}:channel_layouts=stereo,asplit=2[voice][key]`)
    parts.push(
      `${bed}[key]sidechaincompress=threshold=${duck.threshold}:ratio=${duck.ratio}:attack=${duck.attackMs}:release=${duck.releaseMs}[ducked]`,
    )
    parts.push('[voice][ducked]amix=inputs=2:normalize=0:dropout_transition=0[aout]')
  } else {
    parts.push(`[0:a]${bed}amix=inputs=2:normalize=0:dropout_transition=0[aout]`)
  }
  return parts.join(';')
}

const LOOP_SAMPLE_RATE = 48000

function dbToLinear(db: number): number {
  return Number((10 ** (db / 20)).toFixed(4))
}

/** ffmpeg parses these; `37.99999999999999` is noise in a filter graph. */
function sec(n: number): number {
  return Number(n.toFixed(3))
}

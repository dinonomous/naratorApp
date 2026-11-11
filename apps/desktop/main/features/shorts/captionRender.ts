import fsp from 'fs/promises'
import sharp from 'sharp'
import { tmpFile } from '~/shared/storage'
import { captionConcat, captionStates } from '../subtitles/captionStates'
import { VERTICAL } from '../video/kenBurnsGeometry'
import { renderTextPng } from '../video/watermarkRender'
import { SHORTS } from './shorts.config'
import type { ReelWord } from './timeline'
import type { ShortScript } from './script'

const C = SHORTS.captions

/**
 * The reel's captions as one ffconcat overlay list of full-frame transparent PNGs (no libass or drawtext: see
 * watermarkRender). Null when there is nothing to caption. `temps` collects every file made, for the caller to delete.
 */
export async function renderCaptionList(
  script: ShortScript,
  words: readonly ReelWord[],
  reelSeconds: number,
  temps: string[],
): Promise<string | null> {
  const red = new Map(script.sentences.map((s, i) => [i, s.red ?? []] as const))
  const states = captionStates(words, red, reelSeconds, C)
  if (!states.length) return null

  const { width: W, height: H } = VERTICAL
  const maxWidth = Math.floor(2 * (W * (1 - C.safeRight) - W / 2))
  const frame = async (text?: Buffer) => {
    const file = tmpFile('.png')
    temps.push(file)
    let input = text
    let box = { width: 0, height: 0 }
    if (input) {
      const meta = await sharp(input).metadata()
      box = { width: meta.width ?? 1, height: meta.height ?? 1 }
      if (box.width > maxWidth) {
        input = await sharp(input).resize({ width: maxWidth }).png().toBuffer()
        box = { width: maxWidth, height: Math.round((box.height * maxWidth) / box.width) }
      }
    }
    const canvas = sharp({ create: { width: W, height: H, channels: 4, background: '#0000' } })
    await (
      input ? canvas.composite([{ input, left: Math.round((W - box.width) / 2), top: Math.round(C.centreY - box.height / 2) }]) : canvas
    )
      .png({ compressionLevel: 3 })
      .toFile(file)
    return file
  }

  const blank = await frame()
  const files: string[] = []
  for (const s of states) {
    files.push(await frame(await renderTextPng(s.spans, { fontPx: C.fontPx, drop: 0, ...C.outline })))
  }
  const list = tmpFile('.ffconcat')
  temps.push(list)
  await fsp.writeFile(
    list,
    captionConcat(
      states.map((s, i) => ({ start: s.start, end: s.end, file: files[i] })),
      blank,
      reelSeconds,
    ),
  )
  return list
}

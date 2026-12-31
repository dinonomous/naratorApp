import sharp from 'sharp'
import { sheetGeometry, type SheetGeometry, type SheetLayoutOptions } from '../../shared/media/sheetLayout'

export interface SheetPanel {
  label: string
  jpeg: Buffer
  width: number
  height: number
}

/** Plan 37 V1(c): the batch's already-tagged panel JPEGs on one sheet (geometry: shared/media/sheetLayout.ts). */
export async function composeSheet(
  panels: SheetPanel[],
  options: SheetLayoutOptions = {},
): Promise<{ dataUrl: string; geometry: SheetGeometry }> {
  const geometry = sheetGeometry(panels, options)
  const { band } = geometry
  const fontSize = Math.round(band * 0.72)
  // Black on yellow, outside the art: a label the model cannot mistake for lettering in the panel.
  const bands = geometry.cells
    .map(
      (c) =>
        `<rect x="${c.x}" y="${c.y}" width="${c.bandWidth}" height="${band}" fill="#ffd400"/>` +
        `<text x="${c.x + 8}" y="${c.y + band - 9}" font-family="sans-serif" font-size="${fontSize}" font-weight="bold" fill="#000">${c.label}</text>`,
    )
    .join('')
  const art = await Promise.all(
    geometry.cells.map(async (c, i) => ({
      input: await sharp(panels[i].jpeg).resize(c.art.width, c.art.height, { fit: 'fill' }).toBuffer(),
      left: c.art.x,
      top: c.art.y,
    })),
  )
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${geometry.width}" height="${geometry.height}">${bands}</svg>`
  const jpeg = await sharp({ create: { width: geometry.width, height: geometry.height, channels: 3, background: '#2b2b2b' } })
    .composite([...art, { input: Buffer.from(svg), left: 0, top: 0 }])
    .jpeg({ quality: 85 })
    .toBuffer()
  return { dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`, geometry }
}

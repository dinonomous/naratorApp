// Mirrors main/shared/media/panelImage.ts::panelCropBuffer so prototype crops
// match exactly what the app itself would produce from the same bbox.
const sharp = require('sharp')

async function cropPanel(rawImagePath, [x1, y1, x2, y2]) {
  const meta = await sharp(rawImagePath).metadata()
  const left = Math.max(0, x1)
  const top = Math.max(0, y1)
  const width = Math.min(meta.width ?? x2, x2) - left
  const height = Math.min(meta.height ?? y2, y2) - top
  if (width <= 0 || height <= 0) return null
  return sharp(rawImagePath).extract({ left, top, width, height }).png().toBuffer()
}

module.exports = { cropPanel }

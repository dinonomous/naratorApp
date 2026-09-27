import sharp from 'sharp'
import { scraperConfig as cfg } from '~/core/config'
import log from '~/core/logger'

async function readMetas(filePaths: string[]) {
  return Promise.all(
    filePaths.map(async (fp) => {
      const meta = await sharp(fp).metadata()
      return { fp, width: meta.width ?? 0, height: meta.height ?? 0 }
    }),
  )
}

async function resizeToWidth(fp: string, targetWidth: number): Promise<Buffer> {
  return sharp(fp).resize({ width: targetWidth, withoutEnlargement: false }).png().toBuffer()
}

async function stitchPanels(localPaths: string[], outputPath: string): Promise<void> {
  if (localPaths.length === 0) throw new Error('No panels to stitch.')

  log.info(`[scrape] Reading metadata for ${localPaths.length} panel(s)...`)
  const metas = await readMetas(localPaths)
  const canvasWidth = Math.max(...metas.map((m) => m.width))
  log.info(`[scrape] Canvas width: ${canvasWidth}px`)

  log.info('[scrape] Resizing and compositing panels...')
  const gap = cfg.panelGap
  let topCursor = 0
  let totalHeight = 0
  const compositeInputs: { input: Buffer; top: number; left: number }[] = []

  for (let i = 0; i < metas.length; i++) {
    const { fp, width, height } = metas[i]
    const scaleFactor = canvasWidth / width
    const scaledHeight = Math.round(height * scaleFactor)
    const buffer = width !== canvasWidth ? await resizeToWidth(fp, canvasWidth) : await sharp(fp).png().toBuffer()
    compositeInputs.push({ input: buffer, top: topCursor, left: 0 })
    topCursor += scaledHeight + gap
    totalHeight = topCursor
    if ((i + 1) % 10 === 0 || i === metas.length - 1) {
      log.info(`[scrape]   Processed ${i + 1}/${metas.length} panels...`)
    }
  }
  totalHeight -= gap

  log.info(`[scrape] Rendering final image (${canvasWidth}x${totalHeight}px)...`)
  await sharp({
    create: { width: canvasWidth, height: totalHeight, channels: 4, background: cfg.stitchBackground },
  })
    .composite(compositeInputs)
    .png({ compressionLevel: 8 })
    .toFile(outputPath)

  log.info(`[scrape] Stitched image saved -> ${outputPath}`)
}

export { readMetas, resizeToWidth, stitchPanels }

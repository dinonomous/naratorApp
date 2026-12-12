import sharp from 'sharp'
import { FOLD_GUTTER, foldLayout } from '../shared/media/imageFold'
import type { McpBlock } from './content'

const FOLD_NOTE = '(This tall panel is shown folded into two columns: read the LEFT column first, then the RIGHT column, top to bottom.)'

/** Caps every image's long edge for the MCP harness (V1). Never fails a request: an image it cannot read goes out unchanged. */
export async function fitMcpImages(content: McpBlock[]): Promise<McpBlock[]> {
  const out: McpBlock[] = []
  for (const block of content) {
    if (block.type !== 'image') {
      out.push(block)
      continue
    }
    try {
      const src = Buffer.from(block.data, 'base64')
      const { width = 0, height = 0 } = await sharp(src).metadata()
      const layout = foldLayout(width, height)
      if (layout.kind === 'keep') {
        out.push(block)
        continue
      }
      let img: ReturnType<typeof sharp>
      if (layout.kind === 'scale') img = sharp(src).resize(layout.width, layout.height)
      else {
        const top = await sharp(src).extract({ left: 0, top: 0, width, height: layout.halfHeight }).toBuffer()
        const rest = await sharp(src)
          .extract({ left: 0, top: layout.halfHeight, width, height: height - layout.halfHeight })
          .toBuffer()
        img = sharp({ create: { width: layout.width, height: layout.height, channels: 3, background: '#ffffff' } }).composite([
          { input: top, left: 0, top: 0 },
          { input: rest, left: width + FOLD_GUTTER, top: 0 },
        ])
      }
      const data = (await img.jpeg({ quality: 85 }).toBuffer()).toString('base64')
      out.push({ type: 'image', mimeType: 'image/jpeg', data })
      if (layout.kind === 'fold') out.push({ type: 'text', text: FOLD_NOTE })
    } catch (err) {
      console.warn('[mcp] could not fit an image for the harness:', err)
      out.push(block)
    }
  }
  return out
}

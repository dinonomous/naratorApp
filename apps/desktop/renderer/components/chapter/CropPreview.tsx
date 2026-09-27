import { normalizeBox, boxSize, type Box, type NatSize } from './bboxGeometry'

/**
 * Square thumbnail of a bbox region, cropped purely with background-position.
 *
 * No http route needed for a face: the panel's own URL plus the face box is
 * enough, so face thumbnails cost nothing beyond the panel image already loaded.
 */
export function CropPreview({
  imageUrl,
  box,
  natSize,
  size = 72,
}: {
  imageUrl: string
  box: Box
  natSize: NatSize
  size?: number
}) {
  const n = normalizeBox(box)
  const { w, h } = boxSize(n)
  if (!w || !h || !natSize.w) return null
  const scale = size / Math.max(w, h)
  return (
    <div className="shrink-0 overflow-hidden rounded-md border bg-muted" style={{ width: size, height: size }}>
      <div
        className="h-full w-full"
        style={{
          backgroundImage: `url(${imageUrl})`,
          backgroundRepeat: 'no-repeat',
          backgroundSize: `${natSize.w * scale}px ${natSize.h * scale}px`,
          backgroundPosition: `${(size - w * scale) / 2 - n.x1 * scale}px ${(size - h * scale) / 2 - n.y1 * scale}px`,
        }}
      />
    </div>
  )
}

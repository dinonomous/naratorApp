import { cn } from '@/lib/utils'

export type Face = {
  id: number
  x1: number
  y1: number
  x2: number
  y2: number
  name: string | null
  best: string
  gap: number
  detectConf: number
}

/**
 * Draws the castId stage's face boxes over a panel image, each labelled with
 * the character underneath it, and clickable to correct/confirm that face's
 * identity (see PanelCard, which owns the FaceTagMenu popup this opens).
 *
 * Positioned in percentages of the panel's own size rather than pixels: the
 * boxes are stored in the panel crop's pixel space, but the image is rendered
 * at whatever width the column gives it, so percentages scale for free and
 * need no measurement or resize listener.
 *
 * Named and unknown faces are styled differently on purpose. An abstention
 * still shows what it would have guessed, in parentheses — a wrong threshold
 * looks identical to a genuine unknown otherwise, and that distinction is what
 * made the offline evaluation legible. Both are equally clickable: a confident
 * name can still be wrong (a mislabel from a matcher that's only ~95% correct
 * even when it does commit), so review isn't limited to abstentions.
 */
export function FaceBoxOverlay({
  faces,
  panelWidth,
  panelHeight,
  onSelect,
}: {
  faces: Face[]
  panelWidth: number
  panelHeight: number
  /** Fired with the clicked face and the pointer's viewport coordinates (for anchoring a popup). */
  onSelect?: (face: Face, point: { x: number; y: number }) => void
}) {
  if (faces.length === 0 || panelWidth <= 0 || panelHeight <= 0) return null

  return (
    // pointer-events-none on the wrapper so the gaps between boxes never
    // swallow clicks meant for the card underneath; only the boxes themselves
    // (below) re-enable pointer events.
    <div className="pointer-events-none absolute inset-0">
      {faces.map((face) => {
        const named = face.name !== null
        const left = (face.x1 / panelWidth) * 100
        const top = (face.y1 / panelHeight) * 100
        const width = ((face.x2 - face.x1) / panelWidth) * 100
        const height = ((face.y2 - face.y1) / panelHeight) * 100

        return (
          <div
            key={face.id}
            className={cn('absolute', onSelect && 'pointer-events-auto cursor-pointer')}
            style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` }}
            onClick={(e) => {
              if (!onSelect) return
              e.stopPropagation()
              onSelect(face, { x: e.clientX, y: e.clientY })
            }}
          >
            <div
              className={cn(
                'size-full rounded-sm border-2 transition-colors',
                named ? 'border-emerald-400' : 'border-amber-400/70 border-dashed',
                onSelect && 'hover:brightness-125',
              )}
            />
            {/* Label sits just below the box, centred on it, and is allowed to
                overflow the box's own width so a long name isn't clipped. */}
            <div className="absolute left-1/2 top-full flex -translate-x-1/2 justify-center pt-0.5">
              <span
                className={cn(
                  'whitespace-nowrap rounded px-1 py-px text-[10px] font-medium leading-tight',
                  named ? 'bg-emerald-500 text-white' : 'bg-amber-500/80 text-black',
                )}
                title={`gap ${face.gap.toFixed(3)} · detector ${face.detectConf.toFixed(2)}${onSelect ? ' · click to correct' : ''}`}
              >
                {named ? face.name : `(${face.best})`}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}

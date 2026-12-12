import { cn } from '@/lib/utils'
import { boxSize, normalizeBox, pct, HANDLE_PX, PALETTE, type Box, type HandleId, type NatSize } from './bboxGeometry'

const HANDLES: { id: HandleId; cursor: string }[] = [
  { id: 'tl', cursor: 'nwse-resize' },
  { id: 'tr', cursor: 'nesw-resize' },
  { id: 'bl', cursor: 'nesw-resize' },
  { id: 'br', cursor: 'nwse-resize' },
]

/** Live w×h readout pinned under a box while it is being drawn or resized. */
function SizeTag({ box, className }: { box: Box; className?: string }) {
  const { w, h } = boxSize(normalizeBox(box))
  return (
    <span
      className={cn(
        'pointer-events-none absolute -bottom-6 left-0 rounded bg-background/90 px-1.5 py-0.5 font-mono text-[10px] leading-tight text-foreground shadow-sm ring-1 ring-border',
        className,
      )}
    >
      {Math.round(w)} × {Math.round(h)}
    </span>
  )
}

/** Live preview rectangle while a panel box is being dragged out. */
export function DraftRect({ box, natSize, showSize = false }: { box: Box; natSize: NatSize; showSize?: boolean }) {
  const n = normalizeBox(box)
  const style: React.CSSProperties = {
    position: 'absolute',
    left: pct(n.x1, natSize.w),
    top: pct(n.y1, natSize.h),
    width: pct(n.x2 - n.x1, natSize.w),
    height: pct(n.y2 - n.y1, natSize.h),
    pointerEvents: 'none',
  }
  return (
    <div style={style} className="border-2 border-dashed border-amber-400 bg-amber-400/20">
      {showSize && <SizeTag box={n} />}
    </div>
  )
}

/** One panel's box over the chapter image: its colour, selection ring, corner handles and size tag. */
export function PanelBox({
  index,
  panelIndex,
  textOnly,
  animated,
  box,
  natSize,
  selected,
  hovered,
  dirty,
  idle,
  drawing,
  onPointerDown,
  onHover,
}: {
  /** Only lettering: read by OCR, skipped by the vision model, never a clip. */
  textOnly?: boolean
  /** An animated panel (a GIF in the episode): vision sees its frames and the video loops them. */
  animated?: boolean
  /** Position in the panel list, for the colour. */
  index: number
  panelIndex: number
  box: Box
  natSize: NatSize
  selected: boolean
  hovered: boolean
  dirty: boolean
  /** Select mode: boxes move and resize. */
  idle: boolean
  drawing: boolean
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>, handle?: HandleId) => void
  onHover: (over: boolean) => void
}) {
  const color = PALETTE[index % PALETTE.length]
  return (
    <div
      onPointerDown={(e) => onPointerDown(e)}
      onClick={(e) => e.stopPropagation()}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
      className="absolute transition-colors"
      style={{
        left: pct(box.x1, natSize.w),
        top: pct(box.y1, natSize.h),
        width: pct(box.x2 - box.x1, natSize.w),
        height: pct(box.y2 - box.y1, natSize.h),
        border: `2px ${dirty ? 'dashed' : 'solid'} ${color}`,
        backgroundColor: selected ? `${color}26` : hovered ? `${color}14` : 'transparent',
        boxShadow: selected ? `0 0 0 2px ${color}, 0 0 0 4px rgb(0 0 0 / 0.35)` : undefined,
        cursor: idle ? 'move' : 'crosshair',
        pointerEvents: drawing ? 'none' : 'auto',
      }}
    >
      <span
        className="absolute left-0 top-0 rounded-br px-1 text-[10px] font-semibold leading-tight text-black/85"
        style={{ backgroundColor: color }}
      >
        {panelIndex}
        {textOnly && <span className="ml-1 font-medium">Text only</span>}
        {animated && <span className="ml-1 font-medium">Animated</span>}
      </span>
      {selected && idle && (
        <>
          {HANDLES.map((h) => (
            <div
              key={h.id}
              onPointerDown={(e) => onPointerDown(e, h.id)}
              className="absolute rounded-full border-2 bg-background shadow-sm"
              style={{
                width: HANDLE_PX,
                height: HANDLE_PX,
                borderColor: color,
                cursor: h.cursor,
                left: h.id === 'tl' || h.id === 'bl' ? -HANDLE_PX / 2 : undefined,
                right: h.id === 'tr' || h.id === 'br' ? -HANDLE_PX / 2 : undefined,
                top: h.id === 'tl' || h.id === 'tr' ? -HANDLE_PX / 2 : undefined,
                bottom: h.id === 'bl' || h.id === 'br' ? -HANDLE_PX / 2 : undefined,
              }}
            />
          ))}
          <SizeTag box={box} />
        </>
      )}
    </div>
  )
}

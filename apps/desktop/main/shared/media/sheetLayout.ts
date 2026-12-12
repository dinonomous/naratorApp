/**
 * Plan 37 V1(c): where each panel of a vision batch sits on ONE grouped image. Pure geometry, import-free
 * (tools/checks/sheetLayout.check.ts); features/vision/sheet.ts draws it.
 *
 * Cells read left to right, then top to bottom. Each cell is a label band (outside the art) over the panel. Panels
 * keep their aspect and share one scale, chosen so the sheet's long edge fits `maxEdge` (the MCP limit). Bands and
 * gutters stay a fixed size, so the cell numbers stay legible however far the art is shrunk.
 */

export const VISION_IMAGE_LAYOUTS = ['panel', 'sheet'] as const
export type VisionImageLayout = (typeof VISION_IMAGE_LAYOUTS)[number]
export const DEFAULT_VISION_IMAGE_LAYOUT: VisionImageLayout = 'panel'

export const SHEET_MAX_EDGE = 2000
export const SHEET_GUTTER = 8
export const SHEET_BAND = 36

export interface SheetCellInput {
  label: string
  width: number
  height: number
}

export interface SheetCell {
  label: string
  /** The cell's top-left (the band's top-left). */
  x: number
  y: number
  bandWidth: number
  /** The panel's own rect, centred under the band. */
  art: { x: number; y: number; width: number; height: number }
}

export interface SheetGeometry {
  width: number
  height: number
  /** Art scale against the sent size (1 = unshrunk). */
  scale: number
  cells: SheetCell[]
}

export function sheetGeometry(inputs: SheetCellInput[], maxEdge = SHEET_MAX_EDGE, gutter = SHEET_GUTTER, band = SHEET_BAND): SheetGeometry {
  const n = inputs.length
  // 2 columns up to 6 panels; a 7th (the context panel) goes to 3 so the sheet does not grow another row.
  const cols = Math.max(1, Math.min(n, n > 6 ? 3 : 2))
  const rows = Math.ceil(n / cols)
  const cellW = Math.max(1, ...inputs.map((i) => i.width))
  const rowH = Array.from({ length: rows }, (_, r) => Math.max(1, ...inputs.slice(r * cols, (r + 1) * cols).map((i) => i.height)))

  const byWidth = (maxEdge - (cols + 1) * gutter) / (cols * cellW)
  const byHeight = (maxEdge - rows * band - (rows + 1) * gutter) / rowH.reduce((a, b) => a + b, 0)
  const scale = Math.max(0.02, Math.min(1, byWidth, byHeight))

  // Floors, so rounding can only make the sheet smaller than the cap.
  const colPx = Math.max(1, Math.floor(cellW * scale))
  const artH = inputs.map((i) => Math.max(1, Math.floor(i.height * scale)))
  const rowPx = rowH.map((_, r) => Math.max(...artH.slice(r * cols, (r + 1) * cols)))

  const cells: SheetCell[] = []
  let y = gutter
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols && r * cols + c < n; c++) {
      const i = r * cols + c
      const w = Math.min(colPx, Math.max(1, Math.floor(inputs[i].width * scale)))
      const x = gutter + c * (colPx + gutter)
      cells.push({
        label: inputs[i].label,
        x,
        y,
        bandWidth: colPx,
        art: { x: x + Math.floor((colPx - w) / 2), y: y + band, width: w, height: artH[i] },
      })
    }
    y += band + rowPx[r] + gutter
  }
  return { width: gutter + cols * (colPx + gutter), height: y, scale, cells }
}

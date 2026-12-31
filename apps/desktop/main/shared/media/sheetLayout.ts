/**
 * Plan 37 V1(c): where each panel of a vision batch sits on ONE grouped image. Pure geometry, import-free
 * (tools/checks/sheetLayout.check.ts); features/vision/sheet.ts draws it.
 *
 * Cells read left to right, then top to bottom. Each cell is a label band (outside the art) over the panel. Panels
 * keep their aspect and share one scale, chosen so the sheet's long edge fits `maxEdge`. Bands and gutters stay a
 * fixed size, so the cell numbers stay legible however far the art is shrunk. The grid picks the column count
 * (1–4) that gives the largest scale, and dense batches split into smaller sheets when a 6-panel sheet would
 * fall below the legibility floor.
 */

export const VISION_IMAGE_LAYOUTS = ['panel', 'sheet'] as const
export type VisionImageLayout = (typeof VISION_IMAGE_LAYOUTS)[number]
export const DEFAULT_VISION_IMAGE_LAYOUT: VisionImageLayout = 'panel'

/** Direct API calls: 3072px long edge. MCP/agent calls: 2000px (many-image tool limit). */
export const SHEET_MAX_EDGE = 3072
export const SHEET_MAX_EDGE_AGENT = 2000
export const SHEET_GUTTER = 4
export const SHEET_BAND = 24
/** A sheet is split until its panels render at least this scale (down to one panel). 0.85 chosen after ch95/ch92 geometry sweeps: 0.90 cost an extra sheet per chapter for little extra scale. */
export const SHEET_MIN_SCALE = 0.85
export const SHEET_MAX_PANELS = 6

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

export interface SheetLayoutOptions {
  maxEdge?: number
  gutter?: number
  band?: number
}

export interface SheetGeometry {
  width: number
  height: number
  /** Art scale against the sent size (1 = unshrunk). */
  scale: number
  cols: number
  rows: number
  gutter: number
  band: number
  cells: SheetCell[]
}

export interface SheetDensityOptions extends SheetLayoutOptions {
  minScale?: number
  maxPanels?: number
}

interface GridChoice {
  cols: number
  rows: number
  scale: number
}

function gridChoice(inputs: SheetCellInput[], cols: number, maxEdge: number, gutter: number, band: number): GridChoice {
  const rows = Math.ceil(inputs.length / cols)
  const cellW = Math.max(1, ...inputs.map((i) => i.width))
  const rowH = Array.from({ length: rows }, (_, r) => Math.max(1, ...inputs.slice(r * cols, (r + 1) * cols).map((i) => i.height)))
  const byWidth = (maxEdge - (cols + 1) * gutter) / (cols * cellW)
  const byHeight = (maxEdge - rows * band - (rows + 1) * gutter) / rowH.reduce((a, b) => a + b, 0)
  return { cols, rows, scale: Math.max(0.02, Math.min(1, byWidth, byHeight)) }
}

export function sheetGeometry(inputs: SheetCellInput[], options: SheetLayoutOptions = {}): SheetGeometry {
  const maxEdge = options.maxEdge ?? SHEET_MAX_EDGE
  const gutter = options.gutter ?? SHEET_GUTTER
  const band = options.band ?? SHEET_BAND
  const n = inputs.length
  if (n === 0) return { width: 0, height: 0, scale: 1, cols: 0, rows: 0, gutter, band, cells: [] }

  let best: GridChoice | null = null
  for (let cols = 1; cols <= Math.min(n, 4); cols++) {
    const g = gridChoice(inputs, cols, maxEdge, gutter, band)
    if (
      !best ||
      g.scale > best.scale + 1e-9 ||
      (Math.abs(g.scale - best.scale) <= 1e-9 && (g.rows < best.rows || (g.rows === best.rows && g.cols < best.cols)))
    )
      best = g
  }
  const { cols, rows, scale } = best!
  const cellW = Math.max(1, ...inputs.map((i) => i.width))
  const rowH = Array.from({ length: rows }, (_, r) => Math.max(1, ...inputs.slice(r * cols, (r + 1) * cols).map((i) => i.height)))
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
  return { width: gutter + cols * (colPx + gutter), height: y, scale, cols, rows, gutter, band, cells }
}

/**
 * Greedy density grouping for sheet batches: largest group (up to maxPanels) whose best-fit sheet still renders
 * at >= minScale, falling back to single-panel sheets for extreme panels. Returns group sizes.
 */
export function sheetDensityGroups(inputs: SheetCellInput[], options: SheetDensityOptions = {}): number[] {
  const minScale = options.minScale ?? SHEET_MIN_SCALE
  const maxPanels = options.maxPanels ?? SHEET_MAX_PANELS
  const layout: SheetLayoutOptions = { maxEdge: options.maxEdge, gutter: options.gutter, band: options.band }
  const groups: number[] = []
  let i = 0
  while (i < inputs.length) {
    const remain = inputs.length - i
    let chosen = 0
    // Test down to one panel so the last panels still honour the legibility floor.
    for (let n = Math.min(maxPanels, remain); n >= 1; n--) {
      if (sheetGeometry(inputs.slice(i, i + n), layout).scale >= minScale) {
        chosen = n
        break
      }
    }
    if (!chosen) chosen = 1
    groups.push(chosen)
    i += chosen
  }
  return groups
}

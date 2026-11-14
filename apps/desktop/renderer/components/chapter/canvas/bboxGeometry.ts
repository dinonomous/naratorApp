// Relative, not `~/`: tools/checks/bboxGeometry.check.ts loads this file under plain node, with no alias.
import { MIN_BOX_SIZE } from '../../../../main/shared/media/panelGeometry'

export { MIN_BOX_SIZE }

export type NatSize = { w: number; h: number }
export type Box = { x1: number; y1: number; x2: number; y2: number }
export type HandleId = 'tl' | 'tr' | 'bl' | 'br'

export const HANDLE_PX = 10

export const PALETTE = [
  '#f87171',
  '#fb923c',
  '#facc15',
  '#4ade80',
  '#34d399',
  '#22d3ee',
  '#60a5fa',
  '#818cf8',
  '#a78bfa',
  '#e879f9',
  '#fb7185',
  '#94a3b8',
]

export function pct(value: number, total: number): string {
  if (!total) return '0%'
  return `${(value / total) * 100}%`
}

/** Converts a client point to natural-image-px coordinates relative to the image element. */
export function clientToNat(clientX: number, clientY: number, imgRect: DOMRect, nat: NatSize): { x: number; y: number } {
  const x = ((clientX - imgRect.left) / imgRect.width) * nat.w
  const y = ((clientY - imgRect.top) / imgRect.height) * nat.h
  return { x: Math.max(0, Math.min(nat.w, x)), y: Math.max(0, Math.min(nat.h, y)) }
}

export function normalizeBox(box: Box): Box {
  return {
    x1: Math.min(box.x1, box.x2),
    y1: Math.min(box.y1, box.y2),
    x2: Math.max(box.x1, box.x2),
    y2: Math.max(box.y1, box.y2),
  }
}

export function boxSize(box: Box): { w: number; h: number } {
  return { w: box.x2 - box.x1, h: box.y2 - box.y1 }
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

export type Point = { x: number; y: number }

export type DragState =
  { kind: 'draft'; start: Point } | { kind: 'move' | 'resize'; panelId: number; handle?: HandleId; origBox: Box; startNat: Point }

/** The box a move/resize drag has reached when the pointer is at `cur`, clamped to the image. */
export function dragBox(drag: Extract<DragState, { kind: 'move' | 'resize' }>, cur: Point, nat: NatSize): Box {
  const dx = cur.x - drag.startNat.x
  const dy = cur.y - drag.startNat.y
  const o = drag.origBox
  if (drag.kind === 'move') return nudgeBox(o, dx, dy, nat)
  // A corner moves its own two edges, and stops MIN_BOX_SIZE short of the opposite ones (no flipped or empty box).
  const h = drag.handle
  return clampBox(
    {
      x1: h === 'tl' || h === 'bl' ? Math.min(o.x1 + dx, o.x2 - MIN_BOX_SIZE) : o.x1,
      y1: h === 'tl' || h === 'tr' ? Math.min(o.y1 + dy, o.y2 - MIN_BOX_SIZE) : o.y1,
      x2: h === 'tr' || h === 'br' ? Math.max(o.x2 + dx, o.x1 + MIN_BOX_SIZE) : o.x2,
      y2: h === 'bl' || h === 'br' ? Math.max(o.y2 + dy, o.y1 + MIN_BOX_SIZE) : o.y2,
    },
    nat,
  )
}

export function nudgeBox(box: Box, dx: number, dy: number, nat: NatSize): Box {
  return clampBox({ x1: box.x1 + dx, y1: box.y1 + dy, x2: box.x2 + dx, y2: box.y2 + dy }, nat)
}

function clampBox(box: Box, nat: NatSize): Box {
  return {
    x1: clamp(box.x1, 0, nat.w),
    y1: clamp(box.y1, 0, nat.h),
    x2: clamp(box.x2, 0, nat.w),
    y2: clamp(box.y2, 0, nat.h),
  }
}

export type NatSize = { w: number; h: number }
export type Box = { x1: number; y1: number; x2: number; y2: number }
export type HandleId = 'tl' | 'tr' | 'bl' | 'br'

export const MIN_BOX_SIZE = 20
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

/** Converts a rendered-px client delta to a natural-image-px delta. */
export function toNatDelta(deltaClientPx: number, renderedSize: number, natSize: number): number {
  if (!renderedSize) return 0
  return (deltaClientPx / renderedSize) * natSize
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
  let next: Box
  if (drag.kind === 'move') {
    next = { x1: o.x1 + dx, y1: o.y1 + dy, x2: o.x2 + dx, y2: o.y2 + dy }
  } else {
    next = { ...o }
    if (drag.handle === 'tl') {
      next.x1 = o.x1 + dx
      next.y1 = o.y1 + dy
    }
    if (drag.handle === 'tr') {
      next.x2 = o.x2 + dx
      next.y1 = o.y1 + dy
    }
    if (drag.handle === 'bl') {
      next.x1 = o.x1 + dx
      next.y2 = o.y2 + dy
    }
    if (drag.handle === 'br') {
      next.x2 = o.x2 + dx
      next.y2 = o.y2 + dy
    }
  }
  return clampBox(next, nat)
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

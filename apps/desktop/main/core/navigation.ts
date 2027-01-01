import { EventEmitter } from 'node:events'

/**
 * Main-initiated in-app navigation (a notification click opens the series'
 * Chapters tab). The renderer subscribes over tRPC (system.navigateEvents);
 * a path requested before the window/renderer exists is held and consumed by
 * the first subscriber, so opening a closed background window still lands.
 */
let pending: string | null = null
const bus = new EventEmitter()

export function navigate(path: string): void {
  // emit() is true when a renderer is listening; only an unheard path is kept for replay.
  if (!bus.emit('navigate', path)) pending = path
}

export function onNavigate(listener: (path: string) => void): () => void {
  bus.on('navigate', listener)
  return () => bus.off('navigate', listener)
}

export function consumePendingNavigation(): string | null {
  const path = pending
  pending = null
  return path
}

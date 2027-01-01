/** Coarse relative time for "last checked / last call" captions. */
export function ago(atMs: number): string {
  const minutes = Math.round((Date.now() - atMs) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.round(hours / 24)} d ago`
}

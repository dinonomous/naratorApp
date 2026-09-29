/**
 * Whether ModelDownloadDialog is open — a tiny external store (not React
 * state) because the sidebar's reopen button and the dialog itself are
 * siblings, not parent/child. Same shape as sonner's toast(): call from
 * anywhere, one component renders the result.
 */
let open = false
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

export function openModelDialog(): void {
  open = true
  emit()
}

export function closeModelDialog(): void {
  open = false
  emit()
}

export function subscribeModelDialog(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getModelDialogOpen(): boolean {
  return open
}

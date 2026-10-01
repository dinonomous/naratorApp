// Import-free: turns a tRPC input (or any value) into a one-line log string that is safe to write to a file
// a beta tester may send us. Pinned by tools/checks/logSummary.check.ts.

const SECRET_KEY = /key|token|secret|password|authorization|cookie|credential/i
const MAX_STRING = 80
const MAX_ITEMS = 8
const MAX_DEPTH = 3
const MAX_TOTAL = 400

function shrink(value: unknown, depth: number): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_STRING ? `${value.slice(0, 40)}…(${value.length} chars)` : value
  }
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? `[${value.length} items]` : '{…}'
  if (Array.isArray(value)) {
    const head = value.slice(0, MAX_ITEMS).map((v) => shrink(v, depth + 1))
    return value.length > MAX_ITEMS ? [...head, `…(+${value.length - MAX_ITEMS})`] : head
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : shrink(v, depth + 1)
  return out
}

/** `undefined` -> '' so a no-input call logs nothing extra. */
export function summarizeInput(input: unknown): string {
  if (input === undefined) return ''
  let text: string
  try {
    text = JSON.stringify(shrink(input, 0)) ?? ''
  } catch {
    return '(unserializable input)'
  }
  return text.length > MAX_TOTAL ? `${text.slice(0, MAX_TOTAL)}…` : text
}

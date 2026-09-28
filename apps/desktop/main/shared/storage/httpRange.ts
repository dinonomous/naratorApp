// Import-free so tools/checks/httpRange.check.ts can run it under plain node.

/**
 * One `bytes=` range → inclusive offsets. `undefined` = serve the whole file
 * (unparseable or multi-range header, which RFC 9110 lets a server ignore);
 * `null` = unsatisfiable (416). `bytes=-N` is the suffix form: the LAST N bytes.
 */
export function parseRange(header: string, size: number): { start: number; end: number } | null | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return undefined
  let start: number
  let end: number
  if (!m[1]) {
    const suffix = Number(m[2])
    if (suffix === 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  }
  return start > end || start >= size ? null : { start, end }
}

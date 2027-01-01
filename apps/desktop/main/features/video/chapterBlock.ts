/**
 * YouTube description chapter block, built from measured starts. Pure and
 * alias-free so tools/checks can pin the rules (first 00:00, >=3 chapters,
 * each >=10s) without ffmpeg or the DB.
 */
export interface RangeMarker {
  start: number
  title: string
}

function chapterTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const pad = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(s / 3600)
  const m = Math.floor(s / 60) % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`
}

export function youtubeChaptersBlock(markers: RangeMarker[], total: number | null): string {
  if (markers.length === 0) return ''
  const entries = markers.map((m) => ({ start: Math.floor(m.start), title: m.title }))
  if (entries[0].start > 0) entries.unshift({ start: 0, title: 'Intro' })
  if (entries.length < 3) return ''
  for (let i = 0; i < entries.length; i++) {
    if (i > 0 && entries[i].start <= entries[i - 1].start) return ''
    const end = i + 1 < entries.length ? entries[i + 1].start : total !== null ? Math.floor(total) : null
    if (end !== null && end - entries[i].start < 10) return ''
  }
  return entries.map((e) => `${chapterTimestamp(e.start)} ${e.title}`).join('\n')
}

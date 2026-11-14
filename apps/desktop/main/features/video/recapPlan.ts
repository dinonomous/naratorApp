import { createHash } from 'crypto'

/**
 * Pure rules for the series' full recap: which chapter videos it was built from, and whether a joined file is
 * believable. Import-free of electron and the DB so tools/checks/recapPlan.check.ts can run it.
 */

/** Names the exact chapter videos a recap was built from, in order. A new, replaced or removed chapter video changes it. */
export function recapKey(chapters: { chapterNumber: number; videoAssetId: string }[]): string {
  const ordered = [...chapters].sort((a, b) => a.chapterNumber - b.chapterNumber)
  return createHash('sha1')
    .update(ordered.map((c) => `${c.chapterNumber}:${c.videoAssetId}`).join(';'))
    .digest('hex')
}

/**
 * Whether a copy-joined file's length is plausible against its inputs; the problem in words, or null when fine.
 * Copying packets drifts a few milliseconds per join (measured +14 ms over two joins), so each join gets 100 ms of
 * slack. A join that dropped or repeated a chapter is off by whole minutes, far outside it.
 */
export function recapLengthProblem(outputSeconds: number | null, inputSeconds: number[]): string | null {
  if (outputSeconds === null || !Number.isFinite(outputSeconds)) return 'the joined file has no readable length'
  const expected = inputSeconds.reduce((a, b) => a + b, 0)
  const tolerance = 1 + 0.1 * inputSeconds.length
  if (Math.abs(outputSeconds - expected) > tolerance) {
    return `the joined file is ${outputSeconds.toFixed(1)}s but its ${inputSeconds.length} inputs add up to ${expected.toFixed(1)}s`
  }
  return null
}

/**
 * Plan 37 J5: model-free checks on a finished chapter, from stored facts only. Pure and import-free
 * (tools/checks/jobReport.check.ts). Each flag is one line a person reads; the count of flags plus castId reviews is
 * the job's "interventions". The video length is not checked: nothing stores it, and probing it on read is not cheap.
 */

export interface ChapterReportInput {
  hasVideo: boolean
  /** The chapter's planned clips, with whether each has a synthesized audio row. */
  clips: { panelIndex: number; hasAudio: boolean; text: string }[]
}

export function chapterFlags({ hasVideo, clips }: ChapterReportInput): string[] {
  const flags: string[] = []
  if (!hasVideo) flags.push('no chapter video')
  const silent = clips.filter((c) => !c.hasAudio).map((c) => c.panelIndex)
  if (silent.length) flags.push(`no audio for panel${silent.length > 1 ? 's' : ''} ${silent.join(', ')}`)
  // A face-group label (#3) in the narration is read out loud as "hash three".
  const labelled = clips.filter((c) => /#\d+\b/.test(c.text)).map((c) => c.panelIndex)
  if (labelled.length)
    flags.push(`a #N face label is left in the narration of panel${labelled.length > 1 ? 's' : ''} ${labelled.join(', ')}`)
  return flags
}

/**
 * Chapters that stopped at the castId review: the one waiting now plus every chapter that went on past it (the stop
 * always happens, REVIEW_AFTER, until plan C4 gates it), so history needs no stored counter.
 */
export const reviewCount = (chapters: { inReview: boolean; pastReview: boolean }[]) =>
  chapters.filter((c) => c.inReview || c.pastReview).length

/** K2: the filler check could not tell, so the chapter was kept as main. `reason` is "<its leaning>? <why>". */
export const kindUnsureFlag = (reason: string) => `side-story check unsure, kept as a main chapter: ${reason}`

/**
 * Plan 37 C4: what the face check left in a chapter. Faces it changed are interventions either way (a person may want
 * to look); `unsure` ones only under a gate: under `stop` the castId review itself is counted (`reviewCount`).
 */
export function faceFlags({ unsure, changed }: { unsure: number; changed: number }, gate: boolean): string[] {
  const s = (n: number) => `${n} face${n > 1 ? 's' : ''}`
  return [
    ...(gate && unsure ? [`${s(unsure)} the face check was unsure of, left as castId named ${unsure > 1 ? 'them' : 'it'}`] : []),
    ...(changed ? [`${s(changed)} changed by the face check`] : []),
  ]
}

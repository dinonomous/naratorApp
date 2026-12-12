/**
 * Plan 37 C1/C2: which of castId's names get a second look, and how big a request is.
 *
 * `gapBelow` is measured, not guessed. `pnpm eval:cast-naming` (dev DB copy, 2026-12-11, encoder face-embed@dev-504b6abd44d2)
 * replays each chapter against the other chapters only, through the shipped decision (hub vote + chapter check), and
 * scores each name the way castId stores it: the centroid gap on enrolled refs (production-style `centroidWithScale`).
 * Pooled over Raising Villains (3106 names, 21 wrong) and Mafia Nanny (1684, 28 wrong), names with gap >= 0.2 are
 * 99.31% right (3763 kept, 26 wrong); below it sit 21% of the names and 47% of the errors (RV 81%, Mafia only 21%:
 * on Mafia the gap barely predicts error, 98.4% right at every cut). The other half of the errors are confident, so
 * the gap alone cannot remove the review stop: that is what the other rules in faceCheckPlan.ts are for.
 */
export const FACE_CHECK = {
  /** A name castId gave with a gap under this is uncertain. */
  gapBelow: 0.2,
  /** Faces one request carries. */
  perRequest: 8,
  /** Faces one chapter may send in all (lowest gap first): bounds what a bad chapter can cost. */
  perChapter: 24,
  /** Candidates drawn on the reference sheet (A, B, C) and gallery faces shown for each. */
  candidates: 3,
  refsPerCandidate: 3,
  /** Width of the panels sent, and of each reference thumbnail. */
  panelPx: 640,
  thumbPx: 140,
} as const

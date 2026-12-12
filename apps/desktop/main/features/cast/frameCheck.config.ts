/**
 * Plan 37 B2: which auto frames get a second look, and how big a request is. The numbers are NOT measured yet:
 * the gate is `pnpm eval:framing -- --choices answers.json` beating the auto frame on the held-out chapters, and until
 * it does the check stays off (series job policy.frameCheck, default false).
 */
export const FRAME_CHECK = {
  /** Top two candidate scores closer than this = the rule is unsure (score units of castConfig.framing). */
  scoreGap: 0.05,
  /** A face or bubble is cut when this share to 1 - this share of it lies inside the frame. */
  cutTol: 0.05,
  /** Candidates drawn (A, B, C); two are distinct when their IoU is under `distinct`. */
  candidates: 3,
  distinct: 0.7,
  /** Panels one chapter may send in all: bounds what a bad chapter can cost. */
  perChapter: 12,
  /** Width of the image sent. */
  panelPx: 800,
} as const

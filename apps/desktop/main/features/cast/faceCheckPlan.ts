/**
 * The pure half of `faceCheck` (plan 37 C1/C2): which faces are uncertain, how a request is cut, and what each
 * answer does. Import-free so tools/checks/faceCheck.check.ts runs it; faceCheck.ts owns the images and the model.
 */

export interface CheckableFace {
  id: number
  panelId: number
  name: string | null
  /** What castId itself said (`panel_faces.auto_name`). */
  autoName: string | null
  gap: number
  checkVerdict: string | null
}

export type Why = 'lowGap' | 'twice' | 'first'

const key = (name: string) => name.trim().toLowerCase()

/**
 * The names castId gave that are worth a model's look. Only castId's own untouched name counts: a face a person
 * named or retagged (`name` differs from `autoName`), or one already checked, is never asked.
 *
 * - `lowGap`: the centroid margin the name was given with is under `gapBelow` (faceCheck.config.ts, measured).
 * - `twice`: the same person is named twice in one panel, and a person is in a panel once.
 * - `first`: nobody in an EARLIER chapter carries this name (`knownBefore`, lower-cased): a newly enrolled member's
 *   first faces are the likeliest to be somebody else.
 *
 * Most reasons first, then lowest gap, capped at `limit`. The bimodal-group case of plan C1 is not here: hub scoring
 * gives one score per pool face, not a split of a group, so exposing it would be a new measurement.
 */
export function uncertainFaces(
  faces: CheckableFace[],
  opts: { gapBelow: number; knownBefore: ReadonlySet<string>; limit?: number },
): { id: number; why: Why[] }[] {
  const seen = new Map<string, number>()
  for (const f of faces) if (f.name) seen.set(`${f.panelId}|${key(f.name)}`, (seen.get(`${f.panelId}|${key(f.name)}`) ?? 0) + 1)
  const found: { id: number; why: Why[]; gap: number }[] = []
  for (const f of faces) {
    if (!f.name || f.checkVerdict || !f.autoName || key(f.autoName) !== key(f.name)) continue
    const why: Why[] = []
    if (f.gap < opts.gapBelow) why.push('lowGap')
    if ((seen.get(`${f.panelId}|${key(f.name)}`) ?? 0) > 1) why.push('twice')
    if (!opts.knownBefore.has(key(f.name))) why.push('first')
    if (why.length) found.push({ id: f.id, why, gap: f.gap })
  }
  found.sort((a, b) => b.why.length - a.why.length || a.gap - b.gap)
  return found.slice(0, opts.limit ?? found.length).map(({ id, why }) => ({ id, why }))
}

/** Requests of at most `size` faces, a panel's faces kept together (they share one image) and panels in reading order. */
export function batchFaces<T extends { panelId: number }>(faces: T[], size: number): T[][] {
  const ordered = [...faces].sort((a, b) => a.panelId - b.panelId)
  const out: T[][] = []
  for (let i = 0; i < ordered.length; i += size) out.push(ordered.slice(i, i + size))
  return out
}

/** The members to offer for a face: the best-ranked `n`, the current name always among them (else it could never be confirmed). */
export function candidatesFor(ranked: string[], current: string | null, n: number): string[] {
  const top = ranked.slice(0, n)
  if (current && !top.some((c) => key(c) === key(current))) top.length < n ? top.push(current) : (top[n - 1] = current)
  return top
}

export interface FaceAnswer {
  /** The face's number in the request, from 1. */
  face: number
  choice: 'A' | 'B' | 'C' | 'new' | 'unsure'
  reason: string
}

export interface Asked {
  id: number
  current: string | null
  candidates: string[]
}

export type Action =
  | { id: number; kind: 'right'; reason: string }
  | { id: number; kind: 'retag'; name: string; reason: string }
  | { id: number; kind: 'new'; reason: string }
  | { id: number; kind: 'unsure'; reason: string }

/** What each answer does, one action per face asked, in request order. A face with no usable answer is `unsure`: it stays as it is. */
export function actionsFrom(asked: Asked[], answers: FaceAnswer[]): Action[] {
  return asked.map((face, i): Action => {
    const answer = answers.find((a) => a.face === i + 1)
    if (!answer) return { id: face.id, kind: 'unsure', reason: 'no answer' }
    const { choice, reason } = answer
    if (choice === 'new') return { id: face.id, kind: 'new', reason }
    if (choice === 'unsure') return { id: face.id, kind: 'unsure', reason }
    const name = face.candidates['ABC'.indexOf(choice)]
    if (!name) return { id: face.id, kind: 'unsure', reason: `chose ${choice}, which was not offered` }
    return face.current && key(name) === key(face.current)
      ? { id: face.id, kind: 'right', reason }
      : { id: face.id, kind: 'retag', name, reason }
  })
}

/**
 * Plan 37 C3: the faces a chapter's vision disputes ask to have re-checked. A dispute names a panel (its number, as
 * vision saw it) and the tag as drawn; it counts only on a face castId itself named that way. A face a person named,
 * retagged or left unnamed is never touched, and vision's word alone never changes a face: these ids go to faceCheck.
 */
export function disputedFaces(
  disputes: { panel: number; tag: string }[],
  panels: { id: number; panelIndex: number }[],
  faces: CheckableFace[],
): number[] {
  const panelId = new Map(panels.map((p) => [p.panelIndex, p.id]))
  const wanted = new Set(disputes.flatMap((d) => (panelId.has(d.panel) ? [`${panelId.get(d.panel)}|${key(d.tag)}`] : [])))
  return faces
    .filter((f) => f.name && f.autoName && key(f.autoName) === key(f.name) && wanted.has(`${f.panelId}|${key(f.name)}`))
    .map((f) => f.id)
}

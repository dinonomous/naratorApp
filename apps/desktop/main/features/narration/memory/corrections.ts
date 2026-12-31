/**
 * Plan 37 M1, the pure half: which of a model's proposed cast corrections may be applied, and as what.
 * Import-free (tools/checks/corrections.check.ts). A correction only counts when its `evidence` is a quote
 * of this chapter's own dialogue or narration; everything else is dropped with a reason, never guessed at.
 */

export interface Correction {
  member: string
  description?: string | null
  name?: string | null
  evidence: string
}

export interface CorrectableMember {
  id: number
  name: string
  aliases: string[]
}

export type CorrectionAction =
  /** The member is now called `name`; `oldName` stays as an alias. A name is never deleted. */
  { kind: 'rename'; id: number; name: string; oldName: string } | { kind: 'describe'; id: number; description: string }

export interface PlannedCorrections {
  actions: CorrectionAction[]
  dropped: { correction: Correction; reason: string }[]
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()

/** Is `evidence` a quote of `text`? Case, whitespace and quote style are ignored; an empty quote is never evidence. */
export function evidenceHolds(evidence: string, text: string): boolean {
  const quote = norm(evidence)
  return quote.length > 0 && norm(text).includes(quote)
}

/** Turns proposed corrections into actions, in order; a later correction sees the names an earlier one took. */
export function planCorrections(corrections: Correction[], members: CorrectableMember[], text: string): PlannedCorrections {
  const names = new Map(members.map((m) => [m.id, { name: m.name, aliases: [...m.aliases] }]))
  const owner = (name: string) => {
    const key = norm(name)
    return members.find((m) => {
      const n = names.get(m.id)!
      return [n.name, ...n.aliases].some((x) => norm(x) === key)
    })
  }
  const actions: CorrectionAction[] = []
  const dropped: PlannedCorrections['dropped'] = []

  for (const correction of corrections) {
    const drop = (reason: string) => dropped.push({ correction, reason })
    const member = owner(correction.member)
    if (!member) {
      drop('unknown member')
      continue
    }
    if (!evidenceHolds(correction.evidence, text)) {
      drop('evidence is not in this chapter')
      continue
    }
    const current = names.get(member.id)!
    const name = correction.name?.trim()
    const description = correction.description?.trim()
    if (correction.name != null && !name) {
      drop('empty name')
      continue
    }
    if (correction.description != null && !description) {
      drop('empty description')
      continue
    }
    if (name && norm(name) !== norm(current.name)) {
      const taken = owner(name)
      if (taken && taken.id !== member.id) {
        drop(`"${name}" already belongs to ${names.get(taken.id)!.name}`)
        continue
      }
      actions.push({ kind: 'rename', id: member.id, name, oldName: current.name })
      current.aliases.push(current.name)
      current.name = name
    }
    if (description) actions.push({ kind: 'describe', id: member.id, description })
    if (!name && !description) drop('nothing to change')
  }
  return { actions, dropped }
}

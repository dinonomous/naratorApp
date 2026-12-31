/**
 * Dev-only: turn the Vision model's stored dialogue into bubble -> speaker suggestions for the label editor.
 * Pure and import-free except type-only imports, so tools/checks/visionSuggestions.check.ts can run it under plain node.
 *
 * Input is ONLY the existing data: the latest vision_results.character_dialogue + the panel's detected bubbles and
 * faces (with the same labels Vision was shown: cast name, or #N for an unresolved group). No prompt or Vision
 * stage change. If the speaker is not in this panel, the nearest occurrence in a neighbouring panel is recorded.
 */
import type { Box, Speaker } from './speakers'

export interface VisionBubbleRef extends Box {
  id: number
}
export interface VisionFaceRef extends Box {
  id: number
  /** Exact tag Vision saw: cast name, or #N for an unresolved group; null = untagged/ignored. */
  label: string | null
}
export interface VisionPanelInput {
  panelId: number
  panelIndex: number
  panelWidth: number
  panelHeight: number
  bubbles: VisionBubbleRef[]
  faces: VisionFaceRef[]
  dialogue: string | null
  model: string | null
}

export interface VisionBorrowedFace {
  panelId: number
  panelIndex: number
  faceId: number
  name: string
  box: Box
}

export interface VisionLineSuggestion {
  index: number
  /** The stored `character_dialogue` line this suggestion came from (one line may cover two bubbles). */
  lineIndex: number
  raw: string
  speakerName: string | null
  text: string
  thought: boolean
  kind: 'face' | 'offscreen' | 'narration' | 'unresolved'
  faceId?: number
  faceName?: string
  /** Speaker named by Vision but not tagged in this panel; nearest face of that name in the chapter. */
  borrowed?: VisionBorrowedFace
  /** Present only when aligned with the detected bubbles. */
  bubbleId?: number
}

export interface VisionPanelSuggestion {
  model: string | null
  rawDialogue: string
  lineCount: number
  bubbleCount: number
  aligned: boolean
  lines: VisionLineSuggestion[]
  /** Labels of the panel's tagged/grouped faces, for naming a corrected speaker in stored dialogue. */
  faceLabels: { id: number; label: string }[]
}

export interface ParsedDialogueLine {
  speakerName: string | null
  thought: boolean
  text: string
}

export interface ChapterCharacter {
  name: string
  panelIndexes: number[]
}

export type DialogueReplacement = { speaker: string | null; thought: boolean } | null
export interface VisionDialogueChange {
  line: number
  /** null = keep the stored speaker prefix; update only the thought marker. */
  speaker: string | null
  thought: boolean
}

const normal = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
const isOffscreen = (s: string) => /^off[- ]?panel$/i.test(s.trim())
const isNarration = (s: string) => /^(?:narrator|caption|system)$/i.test(s.trim())
const readingOrder = (a: Box, b: Box) => a.y1 - b.y1 || a.x1 - b.x1
const dialogueLine = /^(\s*)(.+?)(?:\s*\((thinking)\))?\s*:\s*(.*)$/i

/** `Speaker: "text"`, `Speaker (thinking): "text"`, `Off-panel: "text"`, `Narrator: "text"`. */
export function parseDialogueLine(raw: string): ParsedDialogueLine {
  const line = raw.trim()
  const m = line.match(dialogueLine)
  if (!m) return { speakerName: null, thought: false, text: line }
  let text = m[4].trim()
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) text = text.slice(1, -1)
  return { speakerName: m[2].trim(), thought: !!m[3], text }
}

/** Parses dialogue into non-empty lines. */
export function parseDialogue(raw: string | null): ParsedDialogueLine[] {
  return (raw ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map(parseDialogueLine)
}

/**
 * Fallback for a Vision line that merged adjacent bubbles (common on two bubbles of one speaker):
 * split it into sentences so it can still be mapped to those bubbles when the counts then match.
 */
export function splitDialogueSentences(text: string): string[] {
  const out: string[] = []
  let start = 0
  const boundary = /[.!?]+["'”’)\]]*(?=\s+["“'(\[]?[A-Z])/g
  for (const m of text.matchAll(boundary)) {
    const end = (m.index ?? 0) + m[0].length
    const part = text.slice(start, end).trim()
    if (part) out.push(part)
    start = end
  }
  const tail = text.slice(start).trim()
  if (tail) out.push(tail)
  return out.length ? out : [text]
}

/**
 * Rewrite only the speaker prefixes of a panel's stored dialogue while keeping the spoken text and every
 * unchanged line. `replacements[i] = null` keeps line i as written; `speaker: null` keeps its speaker prefix.
 * Returns original when line counts do not match.
 */
export function rewriteDialogueSpeakers(raw: string, replacements: DialogueReplacement[]): string {
  const parts = raw.split(/(\r?\n)/)
  const nonEmptyCount = parts.filter((part, i) => i % 2 === 0 && part.trim().length > 0).length
  if (nonEmptyCount !== replacements.length) return raw
  let k = 0
  let changed = false
  const out = parts.map((line, i) => {
    if (i % 2 === 1 || !line.trim()) return line
    const r = replacements[k++]
    if (!r) return line
    const m = line.match(dialogueLine)
    if (!m) return line
    const existingSpeaker = m[2].trim()
    const existingThought = !!m[3]
    const speaker = r.speaker ?? existingSpeaker
    const thought = r.thought && !isNarration(speaker)
    if (speaker === existingSpeaker && thought === existingThought) return line
    changed = true
    return `${m[1]}${speaker}${thought ? ' (thinking)' : ''}: ${m[4]}`
  })
  return changed ? out.join('') : raw
}

/** What the editor pre-fills for a line: a local face, narration, else off-panel (including a borrowed face). */
export function suggestedAnswer(line: VisionLineSuggestion): Speaker {
  if (line.kind === 'face' && line.faceId !== undefined) return { kind: 'face', faceId: line.faceId, thought: line.thought }
  if (line.kind === 'narration') return { kind: 'narration', faceId: null, thought: false }
  return { kind: 'offscreen', faceId: null, thought: line.speakerName !== null && line.thought }
}

const sameAnswer = (a: Speaker, b: Speaker) => a.kind === b.kind && a.faceId === b.faceId && a.thought === b.thought

/**
 * Speaker-prefix changes to write back to `character_dialogue` for a panel, given the editor's answers by bubble.
 * Only aligned lines mapped to a bubble with an answer are considered. Lines whose mapping still matches Vision
 * are left byte-for-byte unchanged, and a borrowed/unknown named speaker stays named when saved as off-panel.
 */
export function visionLineChanges(
  suggestion: VisionPanelSuggestion | null,
  answerForBubble: (bubbleId: number) => Speaker | undefined,
  offscreenNameForBubble?: (bubbleId: number) => string | null | undefined,
): VisionDialogueChange[] {
  if (!suggestion?.aligned) return []
  const faceLabels = new Map(suggestion.faceLabels.map((f) => [f.id, f.label]))
  const byLine = new Map<number, (VisionDialogueChange | null)[]>()
  const push = (lineIndex: number, change: VisionDialogueChange | null) => {
    const list = byLine.get(lineIndex)
    if (list) list.push(change)
    else byLine.set(lineIndex, [change])
  }
  for (const line of suggestion.lines) {
    if (line.bubbleId === undefined) continue
    const answer = answerForBubble(line.bubbleId)
    if (!answer) continue
    const suggested = suggestedAnswer(line)
    const overrideName = answer.kind === 'offscreen' ? offscreenNameForBubble?.(line.bubbleId) : undefined
    if (overrideName) {
      if (overrideName === line.speakerName) {
        push(line.lineIndex, answer.thought === line.thought ? null : { line: line.lineIndex, speaker: null, thought: answer.thought })
      } else {
        push(line.lineIndex, { line: line.lineIndex, speaker: overrideName, thought: answer.thought })
      }
      continue
    }
    if (sameAnswer(answer, suggested)) {
      push(line.lineIndex, null)
      continue
    }

    let speaker: string | null = null
    let thought = answer.thought
    if (answer.kind === 'narration') {
      speaker = 'Narrator'
      thought = false
    } else if (answer.kind === 'offscreen') {
      // A line Vision attributed to a named character with no face box here keeps that name.
      speaker = suggested.kind === 'offscreen' ? null : 'Off-panel'
    } else {
      speaker = answer.faceId === null ? null : (faceLabels.get(answer.faceId) ?? null)
    }
    if (speaker !== null ? speaker === line.speakerName && thought === line.thought : thought === line.thought) {
      push(line.lineIndex, null)
      continue
    }
    push(line.lineIndex, { line: line.lineIndex, speaker, thought })
  }

  const changes: VisionDialogueChange[] = []
  for (const list of byLine.values()) {
    // A stored line that merged several bubbles can only be rewritten when every bubble agrees on the change.
    if (list.some((c) => c === null)) continue
    const first = list[0]!
    if (list.every((c) => c!.speaker === first.speaker && c!.thought === first.thought)) changes.push(first)
  }
  return changes.sort((a, b) => a.line - b.line)
}

/** Named/grouped faces in the chapter, with every panel they appear in: choices for an off-panel speaker. */
export function listChapterCharacters(panels: VisionPanelInput[]): ChapterCharacter[] {
  const byName = new Map<string, { name: string; panelIndexes: Set<number> }>()
  for (const panel of panels) {
    for (const face of panel.faces) {
      if (!face.label) continue
      const key = normal(face.label)
      const entry = byName.get(key) ?? { name: face.label, panelIndexes: new Set<number>() }
      entry.panelIndexes.add(panel.panelIndex)
      byName.set(key, entry)
    }
  }
  return [...byName.values()]
    .map((c) => ({ name: c.name, panelIndexes: [...c.panelIndexes].sort((a, b) => a - b) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Build one suggestion block per panel from existing Vision facts. Old chapters work unchanged:
 * this reads only stored character_dialogue, bubbles and faces on demand.
 */
export function buildVisionSuggestions(panels: VisionPanelInput[]): Map<number, VisionPanelSuggestion> {
  const occurrences = new Map<string, VisionBorrowedFace[]>()
  for (const panel of panels) {
    for (const face of panel.faces) {
      if (!face.label) continue
      const key = normal(face.label)
      const list = occurrences.get(key) ?? []
      list.push({
        panelId: panel.panelId,
        panelIndex: panel.panelIndex,
        faceId: face.id,
        name: face.label,
        box: { x1: face.x1, y1: face.y1, x2: face.x2, y2: face.y2 },
      })
      occurrences.set(key, list)
    }
  }

  const out = new Map<number, VisionPanelSuggestion>()
  for (const panel of panels) {
    const rawDialogue = panel.dialogue ?? ''
    const rawLines = rawDialogue.split(/\r?\n/).filter((l) => l.trim().length > 0)
    const parsedLines = rawLines.map((l, lineIndex) => ({ lineIndex, raw: l, ...parseDialogueLine(l.trim()) }))
    const orderedBubbles = [...panel.bubbles].sort(readingOrder)
    let units: { lineIndex: number; raw: string; speakerName: string | null; thought: boolean; text: string }[] = parsedLines
    let aligned = units.length === orderedBubbles.length
    if (!aligned) {
      const expanded = parsedLines.flatMap((l) =>
        splitDialogueSentences(l.text).map((text) => ({
          lineIndex: l.lineIndex,
          raw: l.raw,
          speakerName: l.speakerName,
          thought: l.thought,
          text,
        })),
      )
      if (expanded.length === orderedBubbles.length) {
        units = expanded
        aligned = true
      }
    }
    const lines: VisionLineSuggestion[] = units.map((line, index) => {
      const base = {
        index,
        lineIndex: line.lineIndex,
        raw: line.raw,
        speakerName: line.speakerName,
        thought: line.thought,
        text: line.text,
        ...(aligned ? { bubbleId: orderedBubbles[index].id } : {}),
      }
      if (!line.speakerName) return { ...base, kind: 'unresolved' as const }
      if (isOffscreen(line.speakerName)) return { ...base, kind: 'offscreen' as const }
      if (isNarration(line.speakerName)) return { ...base, kind: 'narration' as const }

      const want = normal(line.speakerName)
      const local = panel.faces.filter((f) => f.label && normal(f.label) === want)
      if (local.length === 1) {
        const f = local[0]
        return { ...base, kind: 'face' as const, faceId: f.id, faceName: f.label ?? undefined }
      }
      if (local.length > 1) return { ...base, kind: 'unresolved' as const }

      const candidates = (occurrences.get(want) ?? [])
        .filter((o) => o.panelId !== panel.panelId)
        .sort(
          (a, b) =>
            Math.abs(a.panelIndex - panel.panelIndex) - Math.abs(b.panelIndex - panel.panelIndex) ||
            (a.panelIndex < panel.panelIndex ? 0 : 1) - (b.panelIndex < panel.panelIndex ? 0 : 1) ||
            a.panelIndex - b.panelIndex ||
            a.faceId - b.faceId,
        )
      if (candidates[0]) return { ...base, kind: 'face' as const, borrowed: candidates[0] }
      return { ...base, kind: 'unresolved' as const }
    })
    out.set(panel.panelId, {
      model: panel.model,
      rawDialogue,
      lineCount: lines.length,
      bubbleCount: orderedBubbles.length,
      aligned,
      lines,
      faceLabels: panel.faces.filter((f): f is VisionFaceRef & { label: string } => !!f.label).map((f) => ({ id: f.id, label: f.label })),
    })
  }
  return out
}

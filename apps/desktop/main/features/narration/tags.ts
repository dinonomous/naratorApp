/**
 * Face-group labels used by narration/shorts: vision's bare `#3` becomes a name or "someone". Group-label
 * assignment itself lives in shared/faceGroupLabels.ts.
 *
 * Pure, no imports: tools/checks run it under plain node.
 */

/** Vision's bare `#3` → the group's name when it has one, else "someone". */
export function renderBareTags(text: string, nameOf: (label: string) => string | null | undefined): string {
  return text.replace(/#\d+\b/g, (label) => nameOf(label)?.trim() || 'someone')
}

/**
 * Face-group labels: vision sees an unnamed face group drawn as `#3` and writes `#3` for that person in its
 * facts. Narration never writes them (the contract says so, and repeatedNames.ts rejects a batch that does).
 *
 * Pure, no imports: tools/checks run it under plain node.
 */

/** Chapter-local labels for a chapter's face groups: `#1`, `#2`… in group-id order. */
export function groupLabels(groupIds: number[]): Map<number, string> {
  return new Map([...groupIds].sort((a, b) => a - b).map((id, i) => [id, `#${i + 1}`]))
}

/** Vision's bare `#3` → the group's name when it has one, else "someone". */
export function renderBareTags(text: string, nameOf: (label: string) => string | null | undefined): string {
  return text.replace(/#\d+\b/g, (label) => nameOf(label)?.trim() || 'someone')
}

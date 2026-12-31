/**
 * Chapter-local labels for a chapter's face groups: `#1`, `#2`… in group-id order. Shared by Vision's face tags,
 * narration's bare-tag renderer and the dev labelling check so all three name the same group the same way.
 * Pure, no imports: tools/checks run it under plain node.
 */
export function groupLabels(groupIds: number[]): Map<number, string> {
  return new Map([...groupIds].sort((a, b) => a - b).map((id, i) => [id, `#${i + 1}`]))
}

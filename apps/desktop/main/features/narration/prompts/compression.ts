/** Folds a chapter that has aged out of the detail window into the running total summary. */
export function buildCompressionPrompt(previousSummary: string, recentText: string): string {
  return `Compress these story events into a running summary.

Previous summary:
${previousSummary || 'This is the beginning of the story.'}

New events to integrate:
${recentText}

Rules:
- 2-3 sentences maximum
- Plain text only
- Keep every character name that appears
- Preserve cause and effect — why things happened matters more than what happened
- Keep unresolved tensions explicit — if something is unresolved, say so
- Write it like a story bible entry, not a recap narration
- Do not editorialize or add drama`
}

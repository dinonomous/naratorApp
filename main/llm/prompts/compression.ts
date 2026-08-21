/**
 * Ported from `app/prompts/compression.py`. `build_scene_summary_prompt` is
 * NOT ported — it's dead code even in Python (never called from
 * `sequence_narration.py` or `memory/store.py`), just a RAG-summary prompt
 * for a feature that was never wired up.
 */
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

import type { LLMService } from '~/shared/llm/llmService'
import * as castRepo from '~/shared/db/repository/castMembers'
import { refreshCharacterDescriptions } from './castEnroll'

/**
 * The narration stage's one remaining hook into the cast registry.
 *
 * `enrollFlaggedCharacters` (the narrator flags a NAME in JSON, this hunts for
 * a matching face among candidate panels) used to live here too — removed:
 * node 1 of the narration graph (graph.ts) no longer emits `new_characters`
 * at all. New cast members are now found detector-first, by
 * `main/features/cast/castVerify.ts`, off castId's own already-detected,
 * still-unnamed faces — grounded in a real face throughout, rather than a
 * name invented from written panel notes with no face attached.
 */

/** End-of-chapter pass: the narration just written is what teaches roles. */
export async function refreshCastDescriptions(
  llm: LLMService,
  seriesSlug: string,
  narrationLines: string[],
): Promise<void> {
  const rows = castRepo.listCastMembersBySeries(seriesSlug)
  const named = new Set(
    narrationLines.join(' ').toLowerCase().match(/[a-z']+/g) ?? [],
  )
  // Only characters this chapter actually narrated — sending the whole registry
  // invites rewrites of entries the chapter never mentioned.
  const appeared = rows.filter((r) =>
    r.name
      .toLowerCase()
      .split(/\s+/)
      .some((part) => named.has(part)),
  )
  if (appeared.length === 0) return

  const updates = await refreshCharacterDescriptions(llm, appeared, narrationLines)
  for (const u of updates) {
    const row = appeared.find((r) => r.name.toLowerCase() === u.name.trim().toLowerCase())
    if (row) castRepo.updateCastMember(row.id, { description: u.description.trim() })
  }
  if (updates.length > 0) {
    console.log(`[Narration Stage] Updated ${updates.length} character description(s)`)
  }
}

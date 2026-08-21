import { config } from '~/core/config'
import type { LLMService } from '~/shared/llm/llmService'
import type { CharacterRow, Panel } from '~/shared/db/schema'
import type { StageRunContext } from '~/pipeline/types'
import * as charactersRepo from '~/shared/db/repository/characters'
import { nameAppearsInSource } from '~/features/narration/narrationGuard'
import { refreshCharacterDescriptions } from './castEnroll'
import { registerCharacterFromPanels } from './castRegistry'

/**
 * The narration stage's two hooks into the cast registry. They live here, in
 * the cast feature, rather than in narration.ts: the narrator is only the
 * thing that DECIDES who is worth enrolling (it is the one step with the full
 * cast list, story memory and 20 panels at once), while everything about what
 * an entry is and when to reject one belongs to cast.
 */

/** What the narrator returns per flagged character — see JSON_OUTPUT's NEW CAST block. */
export interface NewCharacterFlag {
  name: string
  panelIds: number[]
  note: string
}

/**
 * Enrolls the characters this batch flagged. Every rejection here is silent and
 * cheap: the narrator flags them again next batch or next chapter. Returns how
 * many actually landed in the registry.
 */
export async function enrollFlaggedCharacters(
  ctx: StageRunContext,
  flagged: NewCharacterFlag[],
  opts: {
    known: CharacterRow[]
    panelByIndex: Map<number, Panel>
    /** The chapter's own OCR text — see nameAppearsInSource. */
    sourceText: string
    remaining: number
  },
): Promise<number> {
  if (opts.remaining <= 0) {
    console.warn(`[Narration Stage] Cast enrollment cap reached — ignoring ${flagged.length} flagged name(s)`)
    return 0
  }

  const seen = new Set(opts.known.map((c) => c.name.trim().toLowerCase()))
  let registered = 0

  for (const flag of flagged) {
    if (ctx.signal.aborted) throw new Error('cancelled')
    if (registered >= opts.remaining) break

    const key = flag.name.toLowerCase()
    // The narrator re-flags known cast constantly despite the prompt rule, and
    // an upsert would silently replace a good reference face with a worse one.
    if (seen.has(key)) continue
    seen.add(key)

    // A name the chapter never says is an invented descriptor, and the registry
    // is permanent: a bad entry gets fed to vision as known cast from then on.
    if (!nameAppearsInSource(flag.name, opts.sourceText)) {
      console.warn(`[Cast Registry] Ignoring "${flag.name}" — the chapter's own text never says it`)
      continue
    }

    const candidates = flag.panelIds
      .map((id) => opts.panelByIndex.get(id))
      .filter((p): p is Panel => !!p)
    if (candidates.length === 0) {
      console.warn(
        `[Narration Stage] Flagged "${flag.name}" on panels ${flag.panelIds.join(', ')}, none of which are in this chapter`,
      )
      continue
    }

    const row = await registerCharacterFromPanels({
      seriesSlug: ctx.seriesSlug,
      chapterId: ctx.chapterId,
      chapterNumber: ctx.chapterNumber,
      candidates,
      name: flag.name,
      note: flag.note,
      signal: ctx.signal,
    })
    if (row) registered++
  }

  return registered
}

/** End-of-chapter pass: the narration just written is what teaches roles. */
export async function refreshCastDescriptions(
  llm: LLMService,
  seriesSlug: string,
  narrationLines: string[],
): Promise<void> {
  const rows = charactersRepo.listCharactersBySeries(seriesSlug)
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
    if (row) charactersRepo.updateCharacter(row.id, { description: u.description.trim() })
  }
  if (updates.length > 0) {
    console.log(`[Narration Stage] Updated ${updates.length} character description(s)`)
  }
}

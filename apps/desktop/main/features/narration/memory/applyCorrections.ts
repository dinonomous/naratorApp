import * as castRepo from '~/shared/db/repository/castMembers'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import { planCorrections, type Correction } from './corrections'

/** What a correction's evidence may quote: this chapter's narration and the dialogue vision read off its panels. */
export function chapterEvidenceText(chapterId: number): string {
  const narration = narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE).map((r) => r.text)
  const dialogue = visionResultsRepo.listLatestVisionResultsByChapter(chapterId).map((v) => v.characterDialogue ?? '')
  return [...narration, ...dialogue].join('\n')
}

/**
 * Plans the corrections against the series' members and applies the ones whose evidence holds, logging each.
 * A rename is `characters.update`'s name change plus the old name kept as an alias, and the series' faces are
 * relabelled because panel_faces refer to a member by name. Returns how many were applied.
 */
export function applyCorrections(
  seriesSlug: string,
  chapterNumber: number,
  corrections: Correction[],
  text: string,
  memberIds?: number[],
): number {
  if (corrections.length === 0) return 0
  const members = castRepo
    .listCastMembersBySeries(seriesSlug)
    .filter((m) => !memberIds || memberIds.includes(m.id))
    .map((m) => ({ id: m.id, name: m.name, aliases: castRepo.aliasesOf(m) }))
  const { actions, dropped } = planCorrections(corrections, members, text)
  const tag = `[cast-correction] ${seriesSlug} ch${chapterNumber}`
  for (const d of dropped) console.warn(`${tag}: dropped ${JSON.stringify(d.correction)} (${d.reason})`)
  for (const a of actions) {
    if (a.kind === 'rename') {
      castRepo.updateCastMember(a.id, { name: a.name })
      castRepo.addAlias(a.id, a.oldName)
      panelFacesRepo.renameAcrossSeries(seriesSlug, a.oldName, a.name)
      console.log(`${tag}: renamed "${a.oldName}" to "${a.name}" (old name kept as an alias)`)
    } else {
      castRepo.updateCastMember(a.id, { description: a.description })
      console.log(`${tag}: description of member ${a.id} replaced`)
    }
  }
  return actions.length
}

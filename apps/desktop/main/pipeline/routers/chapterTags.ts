import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import { panelUrl } from '~/shared/storage/server'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { nameGroup } from '~/features/cast/castResolve'
import { finalizeNarrationMemory, renderChapterNarration } from '~/features/narration/narration'
import { MARK_CLOSE, MARK_OPEN, parseTags, renderTags } from '~/features/narration/tags'
import { findActiveRunForChapter } from '../jobRunner'

/**
 * A chapter's name tags and the questions the resolver left for a person (docs/plans/desktop/18-chapter-name-tags.md).
 *
 * Here, not in a feature: answering touches cast (a face group is named), narration (text re-rendered, the
 * summary rewritten) and the run (voicing has to be redone) — orchestration, like chapterRanges.
 */

function requireChapter(chapterId: number) {
  const chapter = chaptersRepo.getChapter(chapterId)
  if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })
  return chapter
}

export const chapterTagsRouter = router({
  /** Every tag of the chapter, open questions first, each with the panels and lines it appears in. */
  list: publicProcedure.input(z.number()).query(({ input: chapterId }) => {
    const tags = chapterTagsRepo.listByChapter(chapterId)
    if (tags.length === 0) return []
    const byTag = new Map(tags.map((t) => [t.tag, t]))
    const panels = new Map(panelsRepo.listPanelsByChapter(chapterId).map((p) => [p.panelIndex, p]))
    const rows = narrationResultsRepo
      .listLatestNarrationResultsByChapter(chapterId, DEFAULT_LANGUAGE)
      .filter((r) => r.template)
      .sort((a, b) => a.panelIndex - b.panelIndex)
    const shown = (id: string) => {
      const t = byTag.get(id)
      return t && { name: t.status === 'named' ? t.name : null, description: t.description }
    }

    const order = { question: 0, open: 1, named: 2, nameless: 3 } as const
    return tags
      .map((t) => ({
        tag: t.tag,
        description: t.description,
        status: t.status,
        name: t.name,
        candidates: JSON.parse(t.candidates) as string[],
        evidence: t.evidence,
        resolvedBy: t.resolvedBy,
        hasFace: t.faceGroupId !== null && Boolean(faceGroupsRepo.getGroup(t.faceGroupId)),
        appearances: rows
          .filter((r) => parseTags(r.template!).some((m) => m.id === t.tag))
          .map((r) => {
            const panel = panels.get(r.panelIndex)
            return {
              panelIndex: r.panelIndex,
              imageUrl: panel ? panelUrl(panel) : null,
              line: renderTags(r.template!, (id) => {
                const value = shown(id)
                if (id !== t.tag || !value) return value
                return { name: `${MARK_OPEN}${value.name || value.description || 'someone'}${MARK_CLOSE}` }
              }),
            }
          }),
      }))
      .sort((a, b) => order[a.status] - order[b.status])
  }),

  /**
   * Answers one or more tags at once: a name, or null for "the story never names them". One save re-renders
   * the chapter's text once, rewrites its summary once, and — when the chapter was already voiced — queues
   * voicing again, so the next run resumes at tts.
   */
  answer: publicProcedure
    .input(
      z.object({
        chapterId: z.number(),
        answers: z.array(z.object({ tag: z.string(), name: z.string().trim().max(80).nullable() })).min(1),
      }),
    )
    .mutation(async ({ input }) => {
      const chapter = requireChapter(input.chapterId)
      // An answer re-renders the text and re-queues voicing: a running stage would read half of it.
      const active = findActiveRunForChapter(chapter.seriesSlug, chapter.chapterNumber)
      if (active)
        throw new TRPCError({ code: 'CONFLICT', message: `Cancel the active ${active.lastStage ?? 'pipeline'} run before answering` })
      const tags = new Map(chapterTagsRepo.listByChapter(chapter.id).map((t) => [t.tag, t]))

      for (const { tag, name } of input.answers) {
        const row = tags.get(tag)
        if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: `No tag ${tag} in this chapter` })
        const group = row.faceGroupId !== null ? faceGroupsRepo.getGroup(row.faceGroupId) : undefined
        if (name) {
          let finalName = name
          // A face group is named the way a click on its card names it: the face is enrolled, so the next
          // chapter's castId knows this person. A tag with no face only names this chapter's text.
          if (group) {
            const known = castRepo.findByNameOrAlias(chapter.seriesSlug, name)
            const memberId = await nameGroup({ groupId: group.id, castMemberId: known?.id, name }, 'human')
            finalName = castRepo.getCastMember(memberId)?.name ?? name
          }
          chapterTagsRepo.decide(chapter.id, tag, {
            status: 'named',
            name: finalName,
            candidates: row.candidates,
            evidence: row.evidence,
            resolvedBy: 'human',
          })
        } else {
          if (group?.status === 'unresolved') faceGroupsRepo.markIgnored(group.id, 'human')
          chapterTagsRepo.decide(chapter.id, tag, {
            status: 'nameless',
            name: null,
            candidates: row.candidates,
            evidence: row.evidence,
            resolvedBy: 'human',
          })
        }
      }

      const changed = renderChapterNarration(chapter.id)
      if (changed > 0) {
        await withUsageScope({ seriesSlug: chapter.seriesSlug, chapterNumber: chapter.chapterNumber, stage: 'narration' }, () =>
          finalizeNarrationMemory(
            {
              chapterId: chapter.id,
              seriesSlug: chapter.seriesSlug,
              chapterNumber: chapter.chapterNumber,
              signal: new AbortController().signal,
            },
            { summaryOnly: true },
          ),
        )
        // Already voiced: the audio says the old words. A pending tts job makes the next run resume there.
        const tts = jobsRepo.listLatestJobsForEntity('chapter', String(chapter.id), ['tts'])[0]
        if (tts?.status === 'done') jobsRepo.createJob({ type: 'tts', entityType: 'chapter', entityId: String(chapter.id) })
      }
      return { changed, questionsLeft: chapterTagsRepo.countQuestions(chapter.id) }
    }),
})

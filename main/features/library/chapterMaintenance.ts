import fsp from 'fs/promises'
import { STAGE_ORDER } from '~/pipeline/types'
import { panelAudioPath } from '~/features/tts/ttsSynth'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as artifactsRepo from '~/shared/db/repository/artifacts'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as storyStateRepo from '~/shared/db/repository/storyState'
import { deleteAsset } from '~/shared/storage'

/**
 * Deletes every vision/narration/audio result for one panel, plus its scratch
 * wav. Order matters: audio_results references narration_results, so it goes
 * first.
 *
 * Shared by chapter reset/delete (main/features/library/routers/chapters.ts) and
 * re-chunking (main/features/chunking/chunk.ts) — both need to clear a panel's
 * downstream results, just with different handling of the panel row itself.
 */
export async function clearPanelResults(panelId: number): Promise<void> {
  visionResultsRepo.deleteByPanel(panelId)
  // Must go with the rest: panel_faces FKs into panels, so leaving these behind
  // makes deleting the panel row fail on the constraint.
  panelFacesRepo.deleteByPanel(panelId)
  audioResultsRepo.deleteByPanel(panelId)
  await fsp.rm(panelAudioPath(panelId), { force: true }).catch(() => {})
  narrationResultsRepo.deleteByPanel(panelId)
}

/**
 * Clears vision→video outputs for every panel in a chapter (keeping the
 * panels themselves), clears the chapter's video artifact, and re-queues
 * pending jobs for vision/narration/tts/video so the next
 * `runChapterPipeline()` call resumes from vision — mirrors
 * `/library/.../chapters/{n}/reset`. Used directly by chapter reset, and by
 * the chunk stage when re-chunking (Python: "re-chunking invalidates
 * downstream work").
 */
export async function clearDownstreamOutputs(
  chapterId: number,
  options?: { clearSummary?: boolean; clearRecentChunks?: boolean },
): Promise<void> {
  const chapter = chaptersRepo.getChapter(chapterId)
  if (!chapter) throw new Error(`No such chapter: ${chapterId}`)

  for (const panel of panelsRepo.listPanelsByChapter(chapterId)) {
    await clearPanelResults(panel.id)
  }
  artifactsRepo.deleteByEntity('chapter', String(chapterId))
  const oldVideoAssetId = chapter.videoAssetId
  // Re-chunking overwrites this to 'chunked' right after — harmless either way.
  chaptersRepo.updateChapter(chapterId, { videoAssetId: null, status: 'pending' })
  if (oldVideoAssetId) await deleteAsset(oldVideoAssetId)

  if (options?.clearSummary) {
    chapterSummariesRepo.deleteByChapter(chapterId)
  }
  if (options?.clearRecentChunks) {
    const state = storyStateRepo.getStoryState(chapter.seriesSlug)
    storyStateRepo.putStoryState(chapter.seriesSlug, { ...state, recentChunks: [] })
  }

  for (const stage of STAGE_ORDER) {
    jobsRepo.createJob({ type: stage, entityType: 'chapter', entityId: String(chapterId) })
  }
}

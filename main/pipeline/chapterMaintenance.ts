import fsp from 'fs/promises'
import { STAGE_ORDER } from './types'
import { panelAudioPath } from './ttsSynth'
import * as ocrResultsRepo from '../db/repository/ocrResults'
import * as visionResultsRepo from '../db/repository/visionResults'
import * as narrationResultsRepo from '../db/repository/narrationResults'
import * as audioResultsRepo from '../db/repository/audioResults'
import * as artifactsRepo from '../db/repository/artifacts'
import * as jobsRepo from '../db/repository/jobs'
import * as panelsRepo from '../db/repository/panels'
import * as chaptersRepo from '../db/repository/chapters'
import * as chapterSummariesRepo from '../db/repository/chapterSummaries'
import * as storyStateRepo from '../db/repository/storyState'
import { deleteAsset } from '../storage'

/**
 * Deletes every vision/narration/audio result for one panel, plus its scratch
 * wav. Order matters: audio_results references narration_results, so it goes
 * first.
 *
 * Shared by chapter reset/delete (main/trpc/routers/chapters.ts) and
 * re-chunking (main/pipeline/stages/chunk.ts) — both need to clear a panel's
 * downstream results, just with different handling of the panel row itself.
 */
export async function clearPanelResults(panelId: number): Promise<void> {
  ocrResultsRepo.deleteByPanel(panelId)
  visionResultsRepo.deleteByPanel(panelId)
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

import fsp from 'fs/promises'
import { panelAudioPath } from '~/features/tts/ttsSynth'
import * as visionResultsRepo from '~/shared/db/repository/visionResults'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as artifactsRepo from '~/shared/db/repository/artifacts'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as chapterImagesRepo from '~/shared/db/repository/chapterImages'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'
import * as scenesRepo from '~/shared/db/repository/scenes'
import * as audioLayersRepo from '~/shared/db/repository/audioLayers'
import * as storyStateRepo from '~/shared/db/repository/storyState'
import { deleteAsset } from '~/shared/storage'
import { detachAsset } from '~/shared/storage/lifecycle'
import type { Job } from '~/shared/db/schema'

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
 * the chunk stage, since re-chunking invalidates downstream work.
 */
export async function clearDownstreamOutputs(
  chapterId: number,
  // The pipeline's stage list, passed in: library must not import pipeline/.
  requeueStages: readonly Job['type'][],
  options?: { clearSummary?: boolean; clearRecentChunks?: boolean },
): Promise<void> {
  const chapter = chaptersRepo.getChapter(chapterId)
  if (!chapter) throw new Error(`No such chapter: ${chapterId}`)

  // Before the panel loop: clearPanelResults drops panel_faces, and a group
  // whose faces are gone is junk that also blocks deleting the chapter.
  faceGroupsRepo.deleteForChapter(chapterId)
  // The narration they name is cleared below.
  chapterTagsRepo.deleteByChapter(chapterId)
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

  for (const stage of requeueStages) {
    jobsRepo.createJob({ type: stage, entityType: 'chapter', entityId: String(chapterId) })
  }
}

/**
 * Deletes one chapter and everything that hangs off it.
 *
 * Extracted from `chapters.remove` so `series.remove` reuses the exact same
 * cascade instead of a second copy that drifts — a missed table here leaks rows
 * that FK into a deleted parent, and a missed asset leaks a file the startup
 * orphan sweep then deletes on its own schedule.
 *
 * Order is load-bearing throughout: results before panels, the chapter row
 * before the assets it references, so nothing is ever deleted while a live row
 * still points at it. `rebuildFullRecap` is deliberately NOT called here — a
 * caller removing the whole series does not want the recap rebuilt N times on
 * its way to deleting it.
 */
export async function deleteChapterCascade(chapterId: number): Promise<void> {
  const chapter = chaptersRepo.getChapter(chapterId)
  if (!chapter) return

  faceGroupsRepo.deleteForChapter(chapterId)
  for (const panel of panelsRepo.listPanelsByChapter(chapterId)) {
    await clearPanelResults(panel.id)
    // jobs.entityType includes 'panel' (panel_narration_refresh). No FK holds
    // these, so leaving them behind does not block the delete — it just leaves
    // Activity showing jobs for panels that no longer exist.
    jobsRepo.deleteByEntity('panel', String(panel.id))
    panelsRepo.deletePanel(panel.id)
  }
  scenesRepo.deleteByChapter(chapterId)
  chapterSummariesRepo.deleteByChapter(chapterId)
  chapterTagsRepo.deleteByChapter(chapterId)
  // Placed SFX/ambience go with the chapter. Their assets are freed here
  // rather than left to the startup orphan sweep, same as the video below.
  for (const layer of audioLayersRepo.deleteByChapter(chapterId)) {
    await deleteAsset(layer.assetId)
  }
  artifactsRepo.deleteByEntity('chapter', String(chapterId))
  jobsRepo.deleteByEntity('chapter', String(chapterId))
  const stripAssetIds = chapterImagesRepo.deleteChapterImageStrips(chapterId)
  chaptersRepo.deleteChapter(chapterId)
  for (const assetId of stripAssetIds) await detachAsset(assetId)
  if (chapter.videoAssetId) await deleteAsset(chapter.videoAssetId)
  if (chapter.rawImageAssetId) await deleteAsset(chapter.rawImageAssetId)
}

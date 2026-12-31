import { cleanedPanelRawWithStatus } from '~/features/cleaning/clean'
import { panelAnimationFrames } from '~/shared/media/panelImage'
import { rotateRawImage } from '~/shared/media/rawImage'
import * as panelRotationsRepo from '~/shared/db/repository/panelRotations'
import type { Panel } from '~/shared/db/schema'

/**
 * A clip's picture: an animated panel's frames (plan 36), or the text-cleaned still. An animated panel keeps its
 * text, since removing it frame by frame would flicker. Every clip renderer (chapter, short, intro) asks here, so
 * the dev-labelled clockwise quarter turns are applied to every video output and match the editor's framed preview.
 */
export async function clipPicture(panel: Panel, signal?: AbortSignal) {
  const turns = panelRotationsRepo.getForPanel(panel.id)
  const animation = await panelAnimationFrames(panel, { framed: true, signal })
  if (animation) {
    const turned = turns ? { ...animation, frame: async (k: number) => rotateRawImage(await animation.frame(k), turns) } : animation
    return { image: await turned.frame(0), animation: turned, restored: false }
  }
  const cleaned = await cleanedPanelRawWithStatus(panel, signal)
  return {
    image: cleaned.image && turns ? rotateRawImage(cleaned.image, turns) : cleaned.image,
    animation: null,
    restored: cleaned.restored,
  }
}

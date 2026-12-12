import { cleanedPanelRawWithStatus } from '~/features/cleaning/clean'
import { panelAnimationFrames } from '~/shared/media/panelImage'
import type { Panel } from '~/shared/db/schema'

/**
 * A clip's picture: an animated panel's frames (plan 36), or the text-cleaned still. An animated panel keeps its
 * text, since removing it frame by frame would flicker. Every clip renderer (chapter, short, intro) asks here.
 */
export async function clipPicture(panel: Panel, signal?: AbortSignal) {
  const animation = await panelAnimationFrames(panel, { framed: true, signal })
  if (animation) return { image: await animation.frame(0), animation, restored: false }
  const cleaned = await cleanedPanelRawWithStatus(panel, signal)
  return { image: cleaned.image, animation: null, restored: cleaned.restored }
}

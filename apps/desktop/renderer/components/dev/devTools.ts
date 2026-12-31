/**
 * Developer data collection (docs/plans/desktop/29-text-labels.md): the label editors live in this folder and are
 * not product features. They exist in `pnpm dev` and are compiled out of the packaged renderer (Next inlines
 * NODE_ENV, so every `DEV_TOOLS &&` branch is dead code there). main refuses every labelling route when packaged too.
 */
export const DEV_TOOLS = process.env.NODE_ENV !== 'production'

/** The panel label editors: off, or one combined pass (speakers, Vision check, text, rotation). */
export type LabelMode = 'off' | 'label'

// A per-viewer convenience: someone labelling a chapter wants the editor open on every card, not one click each.
const MODE_KEY = 'narator.labelMode'
export function readLabelMode(): LabelMode {
  if (!DEV_TOOLS) return 'off'
  try {
    const v = window.localStorage.getItem(MODE_KEY)
    // Old saved per-pass modes (speakers/text/vision/rotate) all open the combined pass now.
    return v === 'label' || v === 'speakers' || v === 'text' || v === 'vision' || v === 'rotate' ? 'label' : 'off'
  } catch {
    return 'off'
  }
}
export function writeLabelMode(mode: LabelMode): void {
  try {
    window.localStorage.setItem(MODE_KEY, mode)
  } catch {
    // private window / blocked storage: the switch still works for this session
  }
}

/** Crop pixels. Below this a drag is a stray click, not a box someone meant. */
export const MIN_DRAWN = 12

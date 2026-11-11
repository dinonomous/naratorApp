/**
 * The named pan/zoom presets a scene (panel) can be assigned, via the Effects
 * dialog (renderer/components/chapter/EffectsDialog.tsx). Pure, import-free —
 * same reason as clipPlan.ts/kenBurnsGeometry.ts: the renderer value-imports
 * this to build the picker from the exact same ids scene.ts branches on.
 */

export const VIDEO_EFFECTS = ['none', 'push-in', 'pull-back', 'sweep', 'vertical-pan', 'fast-slow-pullback', 'snap'] as const

/** 'auto' is never a pool choice — it's the "nobody's assigned one yet" fallback. */
export type VideoEffect = 'auto' | (typeof VIDEO_EFFECTS)[number]

export const VIDEO_EFFECT_INFO: Record<(typeof VIDEO_EFFECTS)[number], { label: string }> = {
  none: { label: 'No effect' },
  'push-in': { label: 'Push in' },
  'pull-back': { label: 'Pull back' },
  sweep: { label: 'Sweep' },
  'vertical-pan': { label: 'Vertical pan' },
  'fast-slow-pullback': { label: 'Fast then slow pullback' },
  snap: { label: 'Snap zoom' },
}

/** panels.videoEffect is '' for "not assigned yet". */
export function resolveEffect(value: string | null | undefined): VideoEffect {
  return (VIDEO_EFFECTS as readonly string[]).includes(value ?? '') ? (value as VideoEffect) : 'auto'
}

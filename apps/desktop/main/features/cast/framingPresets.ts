/**
 * The video-frame shapes a panel may be cropped to. ONE list for both consumers: the auto-framing rule
 * (`framing.ts`) and the Frames editor (renderer/components/chapter/framing/framingGeometry.ts value-imports this),
 * so the editor's presets and the rule's candidates cannot drift. Import-free on purpose.
 */

export type Preset = { key: string; label: string; ratio: number; digit: string }

/** Matches OUT_W/OUT_H (main/features/video/kenBurnsGeometry.ts) plus the common vertical-video shapes. */
export const PRESETS: Preset[] = [
  { key: '16:9', label: '16:9', ratio: 16 / 9, digit: '1' },
  { key: '4:5', label: '4:5', ratio: 4 / 5, digit: '2' },
  { key: '1:1', label: '1:1', ratio: 1, digit: '3' },
  { key: '9:16', label: '9:16', ratio: 9 / 16, digit: '4' },
]

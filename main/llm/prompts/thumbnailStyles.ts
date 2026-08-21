/** Ported from `app/thumbnail/styles.py` — manhwa thumbnail composition styles. */

export const THUMBNAIL_STYLES = [
  'before_after',
  'power_reveal',
  'face_reveal',
  'vs_clash',
  'level_up',
  'secret_identity',
  'death_fake_out',
  'army_reveal',
  'romantic_tension',
  'caught_off_guard',
] as const

export type ThumbnailStyle = (typeof THUMBNAIL_STYLES)[number]

const RULES: Record<ThumbnailStyle, string> = {
  before_after:
    "Vertical or horizontal split-screen: left half shows the character's weak/humble past " +
    'state, right half shows their current powerful state. Dramatic contrast in lighting ' +
    '(dim and cold left, warm golden right). Leave a thin negative-space divider and clear ' +
    'empty space at outer edges for text overlay.',
  power_reveal:
    'Full-body or three-quarter shot of the main character surrounded by radiating aura or ' +
    'energy. Background is dark and abstract to make the glow pop. Camera angle slightly ' +
    'low to emphasize presence. Strong rim lighting, volumetric light rays. Clear empty ' +
    'upper and lower thirds for text overlay.',
  face_reveal:
    'Extreme close-up or bust shot, face centered, occupying most of the frame. Expression ' +
    'of shock, cold resolve, or smug confidence. Out-of-focus dramatic background. Hard ' +
    'side-lighting that deepens shadows. Leave space in one corner for a short text label.',
  vs_clash:
    'Two characters facing each other from opposite sides with a collision of energy or ' +
    "light in the center. Symmetrical but not identical—one dominates slightly. Dark, " +
    'charged atmosphere. Motion lines or impact debris. Empty horizontal band at top or ' +
    "bottom for 'VS' or character name labels.",
  level_up:
    'Glowing system UI or status window visible in the mid-ground (rendered as a glowing ' +
    'abstract panel, not with legible text). Character stands in front, arms out or fist ' +
    'raised, bathed in upward light. Vibrant fantasy color palette. Space along the top ' +
    'edge for a stat or level label.',
  secret_identity:
    "Half of the character's face or silhouette in shadow; the lit half reveals a hint of " +
    "their true nature—an aura outline, glowing eye, or subtle costume detail. Background " +
    'split: one side ordinary, one side ominous. Low-key noir lighting. Space on the dark ' +
    'side for a single-word overlay.',
  death_fake_out:
    'Character rising from a fallen or crumpled position, head raised, eyes just opening. ' +
    'Debris or embers floating upward. Backlit from below or behind creating a silhouette ' +
    'halo. Color grade: desaturated shadows, warm amber or red highlights. Clear sky or ' +
    'open space above head for text.',
  army_reveal:
    "Epic wide or bird's-eye establishing shot. Main character small in the foreground, " +
    'an enormous army, crowd, or faction stretching to the horizon behind them. Dramatic ' +
    'sky (storm, sunset, or eclipse). Scale emphasized by depth-of-field. Bottom third ' +
    'available for a count or faction name label.',
  romantic_tension:
    'Two ADULT leads in tight close proximity, faces inches apart, charged eye contact — or ' +
    'one looking away flustered while the other leans in. Flushed cheeks, parted lips, ' +
    'held-breath anticipation, not consummation. Soft warm rim light, shallow depth of field ' +
    'blurring the background. Clothing stays fully on but can read slightly loosened or ' +
    'off-shoulder for intimacy (untucked shirt, loosened collar) — no exposed nudity, nothing ' +
    'explicit. Leave open space beside a face or between the two leads for a short text label.',
  caught_off_guard:
    "A private moment between two ADULT characters interrupted: a third character's shocked " +
    "face, or the pair startled mid-moment, caught looking guilty or flustered. A door or " +
    "curtain frozen mid-swing, or a dropped object, sells the 'walked in on this' beat. Warm " +
    'interior light on the pair against one cooler shadow where the intruder stands. Clothing ' +
    'stays fully on — disarray implied only through posture and a loosened detail, never ' +
    'exposed nudity. Leave clear space near the shocked reaction for a short text label.',
}

/** Composition rule block for the given style. */
export function compositionAddon(style: ThumbnailStyle): string {
  return RULES[style]
}

import { Activity, CloudRain, Heart, Laugh, Minus, Zap, type LucideIcon } from 'lucide-react'
import type { PacingEmotion } from '~/features/narration/pacing.config'

/** A mood, not a status: a colour for a dot or a tinted chip (never an alarm badge) and an icon. */
const EMOTION_LOOK: Record<PacingEmotion, { color: string; icon: LucideIcon }> = {
  tension: { color: '#d2472a', icon: Activity },
  hype: { color: '#e0a548', icon: Zap },
  sadness: { color: '#6f8fd8', icon: CloudRain },
  humor: { color: '#c68be0', icon: Laugh },
  warmth: { color: '#e39a6b', icon: Heart },
  neutral: { color: '#a29e96', icon: Minus },
}

export function emotionLook(emotion: string | null | undefined) {
  return EMOTION_LOOK[emotion as PacingEmotion] ?? EMOTION_LOOK.neutral
}

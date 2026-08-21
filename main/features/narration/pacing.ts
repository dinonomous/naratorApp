/**
 * Ported from `app/services/pacing.py` — backend pacing: TTS speed and
 * pre-roll pause from emotion + intensity. Video clip length follows the
 * WAV; slower speed + pre-roll pause give beats room. Only hype/combat
 * clusters stay brisk — high-intensity emotional lines slow down.
 */

export interface ChunkPacing {
  duration: number
  voiceSpeed: number
  voiceTension: number
  voicePause: number
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export function applyChunkPacing(emotion: string, intensity: number, narration = ''): ChunkPacing {
  const em = (emotion || 'neutral').toLowerCase()
  const t = Math.max(0, Math.min(1, Number(intensity)))
  const trimmed = (narration || '').trim()
  const words = trimmed ? trimmed.split(/\s+/).length : 0
  const isSkip = !trimmed

  if (isSkip) {
    const hold = round2(Math.min(Math.max(1.2 + t * 0.5, 1.2), 2.0))
    return { duration: hold, voiceSpeed: 1.0, voiceTension: 0.35, voicePause: hold }
  }

  let speed = 0.96
  let tension = Math.min(1.0, Math.max(0.2, 0.28 + t * 0.5))
  let pause = 0.0

  if (em === 'hype') {
    speed = Math.min(1.1, 1.02 + t * 0.08)
    tension = Math.min(1.0, tension + 0.1)
  } else if (em === 'humor') {
    speed = Math.min(1.04, 0.98 + t * 0.05)
  } else if (em === 'sadness') {
    speed = Math.max(0.84, 0.94 - t * 0.1)
    tension = Math.min(1.0, tension + 0.08)
    if (t >= 0.45) pause = round2(0.13 + t * 0.29)
  } else if (em === 'tension') {
    speed = Math.max(0.9, 0.96 - t * 0.04)
    tension = Math.min(1.0, tension + 0.12)
    if (t >= 0.72) pause = round2(0.08 + t * 0.18)
  } else if (em === 'warmth') {
    // The inverse of tension: slower and softer, not tighter. Voice tension is
    // pulled *down* (it selects the harder-edged voice in the Kokoro blend), and
    // the pause threshold is the lowest of any emotion — a charged look or a
    // blush needs the room to land, and these beats are short, so without a
    // pause they're over before the viewer registers them.
    speed = Math.max(0.86, 0.93 - t * 0.06)
    tension = Math.max(0.2, tension - 0.12)
    if (t >= 0.4) pause = round2(0.12 + t * 0.24)
  } else {
    // neutral
    speed = Math.max(0.9, 0.96 - t * 0.05)
    if (t >= 0.78) pause = round2(0.1 + t * 0.16)
  }

  // Weighty short lines — land, don't race. Thresholds raised and
  // coefficients cut ~35% across this whole function (2026-08-08, user
  // feedback: "pause is a bit too much") — pause now only kicks in on
  // genuinely high-intensity beats instead of most emotional panels, and is
  // smaller when it does. Panels with no narration at all no longer reach
  // video (see video.ts's collectValidPanels), so the old isSkip hold below
  // no longer affects pacing in practice — left as-is since it's now only
  // informational (narration_results.duration is an estimate column video
  // doesn't read).
  // `humor` is in this list for comic timing, not weight: a Riot punchline is a
  // short high-intensity humor line, and the beat of silence before it is the
  // joke. Without a pre-roll the punch runs straight out of the setup's tail.
  if (words <= 8 && ['sadness', 'neutral', 'tension', 'warmth', 'humor'].includes(em) && t >= 0.55) {
    speed = Math.max(0.82, speed - 0.04)
    pause = Math.max(pause, round2(0.1 + t * 0.13))
  }

  // Longer lines need air to parse
  if (words >= 28) {
    speed = Math.max(0.86, speed - 0.05)
  }

  let duration = 2.0
  if (em === 'tension') duration = 1.8 + (1.0 - t) * 0.4
  else if (em === 'sadness') duration = 3.2 + t * 0.8
  else if (em === 'warmth') duration = 2.8 + t * 0.6
  else if (em === 'hype') duration = 1.2 + (1.0 - t) * 0.4

  return {
    duration: round2(duration),
    voiceSpeed: round2(speed),
    voiceTension: round2(tension),
    voicePause: round2(Math.min(pause, 0.55)),
  }
}

import * as appSettingsRepo from '~/shared/db/repository/appSettings'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import { DEFAULT_VOICE_PROFILE, normalizeProfile, type VoiceProfile } from './voiceProfile'

/**
 * Where voice profiles live. The app default is an `app_settings` row (Settings page); a series may
 * carry its own in `series.voice_profile` (null = follow the default). A series is one narrator, so
 * there is no per-chapter level. Everything read passes normalizeProfile, so an old or hand-edited
 * row can't reach the synthesizer.
 */

const APP_KEY = 'tts.voiceProfile'

function parse(raw: string | null | undefined, where: string): VoiceProfile | null {
  if (!raw) return null
  try {
    return normalizeProfile(JSON.parse(raw))
  } catch (err) {
    console.warn(`[tts] ${where} voice profile is not JSON, using the default: ${(err as Error).message}`)
    return null
  }
}

export function appVoiceProfile(): VoiceProfile {
  return parse(appSettingsRepo.getSetting(APP_KEY), 'app') ?? DEFAULT_VOICE_PROFILE
}

export function setAppVoiceProfile(profile: VoiceProfile): VoiceProfile {
  const clean = normalizeProfile(profile)
  appSettingsRepo.setSetting(APP_KEY, JSON.stringify(clean))
  return clean
}

/** The series' own profile, or null when it follows the app default. */
export function seriesVoiceProfile(seriesSlug: string): VoiceProfile | null {
  return parse(seriesRepo.getSeries(seriesSlug)?.voiceProfile, `series '${seriesSlug}'`)
}

/** Null puts the series back on the app default. */
export function setSeriesVoiceProfile(seriesSlug: string, profile: VoiceProfile | null): VoiceProfile | null {
  const clean = profile ? normalizeProfile(profile) : null
  if (!seriesRepo.updateSeries(seriesSlug, { voiceProfile: clean ? JSON.stringify(clean) : null }))
    throw new Error(`Series '${seriesSlug}' not found`)
  return clean
}

/** What a series is actually voiced with. */
export function voiceProfileFor(seriesSlug: string | undefined): VoiceProfile {
  return (seriesSlug ? seriesVoiceProfile(seriesSlug) : null) ?? appVoiceProfile()
}

export function voiceProfileForPanel(panelId: number): VoiceProfile {
  const chapterId = panelsRepo.getPanel(panelId)?.chapterId
  return voiceProfileFor(chapterId === undefined ? undefined : chaptersRepo.getChapter(chapterId)?.seriesSlug)
}

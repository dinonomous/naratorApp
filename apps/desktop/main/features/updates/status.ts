/**
 * The updater's state, as the renderer sees it. Import-free: the renderer type-imports it and
 * tools/checks/updates.check.ts runs the decisions below under plain node.
 */
export type UpdateStatus =
  | { state: 'idle' } // nothing newer found (or not packaged)
  | { state: 'checking' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string } // downloaded; restarting installs it
  | { state: 'manual'; version: string } // newer build exists, but this platform can't self-update (unsigned macOS)
  | { state: 'error'; message: string }

/**
 * Squirrel.Mac refuses to apply an update to an unsigned app, so until builds are signed
 * (plan 02 R7) macOS gets "download the new version" instead of a download that can't install.
 */
export function statusForAvailable(version: string, platform: string, macAutoUpdate: boolean): UpdateStatus {
  return platform === 'darwin' && !macAutoUpdate ? { state: 'manual', version } : { state: 'downloading', version, percent: 0 }
}

/** Why "Restart to update" must not run now, or null. Quitting mid-run kills the stage and its ffmpeg/TTS work. */
export function installRefusal(status: UpdateStatus, pipelineBusy: boolean): string | null {
  if (status.state !== 'ready') return 'No downloaded update to install.'
  if (pipelineBusy) return 'A chapter is still running. Let it finish or cancel it, then restart to update.'
  return null
}

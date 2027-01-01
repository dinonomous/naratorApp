import { z } from 'zod'
import { app } from 'electron'
import { router, publicProcedure } from '~/trpc/trpc'
import * as syncsRepo from '~/shared/db/repository/seriesSyncs'
import { libraryUpdateSettings, saveLibraryUpdateSettings } from '../pollSettings'
import { applyBackgroundSettings, startAtLoginUnavailableReason, trayUnavailable } from '../background'
import { runDueChecks } from '../syncPoller'

/** Settings → Library updates: the poller switch, background/tray mode, and start at login. */
const view = () => {
  const lastCheckedAtMs = syncsRepo.listSeriesSyncs().reduce((max, row) => Math.max(max, row.lastCheckedAtMs ?? 0), 0) || null
  return {
    ...libraryUpdateSettings(),
    canStartAtLogin: app.isPackaged,
    trayAvailable: !trayUnavailable(),
    startAtLoginProblem: startAtLoginUnavailableReason(),
    platform: process.platform,
    lastCheckedAtMs,
  }
}

export const libraryUpdatesRouter = router({
  get: publicProcedure.query(view),

  set: publicProcedure
    .input(
      z.object({
        autoCheck: z.boolean().optional(),
        keepRunning: z.boolean().optional(),
        startAtLogin: z.boolean().optional(),
        pauseOnBattery: z.boolean().optional(),
      }),
    )
    .mutation(({ input }) => {
      saveLibraryUpdateSettings(input)
      applyBackgroundSettings()
      return view()
    }),

  /** The tray's "Check for new chapters": ignores the schedule, battery pause and the auto switch. */
  checkNow: publicProcedure.mutation(() => runDueChecks(true)),
})

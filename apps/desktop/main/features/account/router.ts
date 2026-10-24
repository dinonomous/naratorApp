import { z } from 'zod'
import { BrowserWindow, shell } from 'electron'
import { TRPCError } from '@trpc/server'
import { observable } from '@trpc/server/observable'
import { router, publicProcedure } from '~/trpc/trpc'
import { WEB_URL } from '~/core/config'
import * as session from './session'
import * as telemetry from './telemetry'

/** Status plus the fields the renderer needs but that aren't part of the login state machine itself. */
function withExtras(status: session.AccountStatus) {
  return { ...status, telemetryEnabled: telemetry.getTelemetryEnabled(), webUrl: WEB_URL }
}

/** Account status, sign-in/out, and device management. `open` is `shell.openExternal` — never called from a test/headless run. */
export const accountRouter = router({
  status: publicProcedure.query(() => withExtras(session.getStatus())),

  // An object, not a bare boolean: electron-trpc 0.7.1 only deserializes a truthy input, so `false` arrived as
  // undefined and the opt-out was always refused.
  setTelemetry: publicProcedure.input(z.object({ enabled: z.boolean() })).mutation(({ input }) => {
    telemetry.setTelemetry(input.enabled)
    return { telemetryEnabled: telemetry.getTelemetryEnabled() }
  }),

  login: publicProcedure.mutation(async () => {
    await session.login((url) => shell.openExternal(url))
    // Best-effort: bring the app back to the front once the browser hands control back.
    BrowserWindow.getAllWindows()[0]?.focus()
  }),

  reopenLogin: publicProcedure.mutation(() => session.reopenLogin((url) => shell.openExternal(url))),

  cancelLogin: publicProcedure.mutation(() => {
    session.cancelLogin()
  }),

  logout: publicProcedure.mutation(() => session.logout()),

  retry: publicProcedure.mutation(() => session.retry()),

  openBetaPage: publicProcedure.mutation(() => shell.openExternal(`${WEB_URL}/beta`)),

  devices: publicProcedure.query(() => session.listDevices()),

  removeDevice: publicProcedure.input(z.object({ id: z.uuid() })).mutation(async ({ input }) => {
    const result = await session.removeDevice(input.id)
    if (!result.ok) {
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: `Device swap limit reached — try again after ${new Date(result.retryAfter).toLocaleString()}`,
      })
    }
    return result
  }),

  // Status snapshots only — never a token. The renderer's sign-in screen and
  // Settings → Account both subscribe to this instead of polling `status`.
  events: publicProcedure.subscription(() =>
    observable<ReturnType<typeof withExtras>>((emit) => {
      emit.next(withExtras(session.getStatus()))
      return session.onAccountChange((status) => emit.next(withExtras(status)))
    }),
  ),
})

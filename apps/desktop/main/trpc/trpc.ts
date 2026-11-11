import { initTRPC } from '@trpc/server'
import log from '~/core/logger'
import { summarizeInput } from '~/core/logSummary'
import { isCancelled } from '~/shared/cancel'

/**
 * tRPC initialization. `publicProcedure` and `router` are the building blocks
 * for every backend module.
 */
const t = initTRPC.create()

/**
 * The beta audit trail: every call the renderer makes — what, how long, how it
 * ended — lands in main.log, with secrets redacted (core/logSummary.ts). A user's
 * click is one of these, so reading the log top to bottom replays their session.
 * `system.log` is the renderer's own log sink and would log itself forever.
 */
const logCalls = t.middleware(async ({ path, type, rawInput, next }) => {
  if (path === 'system.log') return next()
  const detail = summarizeInput(rawInput)
  if (type === 'subscription') {
    log.info(`[ipc] subscribe ${path} ${detail}`.trimEnd())
    return next()
  }
  const started = Date.now()
  const result = await next()
  const line = `[ipc] ${type} ${path} ${Date.now() - started}ms ${detail}`.trimEnd()
  if (result.ok) {
    log.info(line)
  } else {
    const cause = result.error.cause ?? result.error
    if (isCancelled(cause)) log.info(`${line} CANCELLED`)
    else if (result.error.code === 'INTERNAL_SERVER_ERROR') log.error(`${line} FAILED:`, cause)
    else log.warn(`${line} REJECTED ${result.error.code}: ${result.error.message}`)
  }
  return result
})

export const router = t.router
export const mergeRouters = t.mergeRouters
export const publicProcedure = t.procedure.use(logCalls)

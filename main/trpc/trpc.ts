import { initTRPC } from '@trpc/server'

/**
 * tRPC initialization. `publicProcedure` and `router` are the building blocks
 * for every backend module. Add middleware/context here later (auth, logging).
 */
const t = initTRPC.create()

export const router = t.router
export const publicProcedure = t.procedure
export const middleware = t.middleware

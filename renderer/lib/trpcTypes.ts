import type { inferRouterOutputs } from '@trpc/server'
import type { AppRouter } from '../../main/trpc/router'

/** Output types for every procedure, e.g. `RouterOutputs['series']['list']`. */
export type RouterOutputs = inferRouterOutputs<AppRouter>

import { observable } from '@trpc/server/observable'
import { shell } from 'electron'
import { router, publicProcedure } from '~/trpc/trpc'
import { WEB_URL } from '~/core/config'
import { getModelsStatus, onModelsChange, retryModels, type ModelsStatus } from './store'

/** Model download status + retry. Same shape as `account`'s status/events pair. */
export const modelsRouter = router({
  status: publicProcedure.query(() => getModelsStatus()),

  events: publicProcedure.subscription(() =>
    observable<ModelsStatus>((emit) => {
      emit.next(getModelsStatus())
      return onModelsChange((status) => emit.next(status))
    }),
  ),

  retry: publicProcedure.mutation(() => retryModels()),

  // The `update_required` dialog's link: the web download page. Fixed rather than an
  // arbitrary-URL opener — never called from a test/headless run (see account.login).
  openWebUrl: publicProcedure.mutation(() => {
    shell.openExternal(`${WEB_URL}/download`)
  }),
})

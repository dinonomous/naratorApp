import { observable } from '@trpc/server/observable'
import { router, publicProcedure } from '~/trpc/trpc'
import { checkForUpdates, getUpdateStatus, installUpdate, onUpdateChange, openDownloadPage } from './updater'
import type { UpdateStatus } from './status'

/** App self-update. Same status/events pair as `models` and `account`. */
export const updatesRouter = router({
  status: publicProcedure.query(() => getUpdateStatus()),

  events: publicProcedure.subscription(() =>
    observable<UpdateStatus>((emit) => {
      emit.next(getUpdateStatus())
      return onUpdateChange((status) => emit.next(status))
    }),
  ),

  check: publicProcedure.mutation(() => checkForUpdates()),
  install: publicProcedure.mutation(() => installUpdate()),
  openDownload: publicProcedure.mutation(() => openDownloadPage()),
})

import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import { connect, connectCommand, disconnect, harnessStatus } from './connect'
import { HARNESSES } from './stopHook'
import { getToken, rotateToken, serverStatus, setEnabled, startAgentServer, stopAgentServer } from './server'

/** Settings → Agents: the on/off switch and one Connect row per harness. */

const harness = z.enum(HARNESSES)

export const mcpRouter = router({
  status: publicProcedure.query(async () => {
    const server = serverStatus()
    const harnesses = await harnessStatus()
    return {
      ...server,
      harnesses: Object.fromEntries(
        Object.entries(harnesses).map(([name, h]) => [
          name,
          { ...h, command: server.url ? connectCommand(name as 'codex', server.url) : null, lastSeen: server.lastSeen[name] ?? null },
        ]),
      ) as Record<
        z.infer<typeof harness>,
        Awaited<ReturnType<typeof harnessStatus>>[z.infer<typeof harness>] & { command: string | null; lastSeen: number | null }
      >,
    }
  }),

  // Not a bare boolean: electron-trpc 0.7.1 drops a falsy input, so `false` arrived as undefined.
  setEnabled: publicProcedure.input(z.object({ enabled: z.boolean() })).mutation(({ input }) => setEnabled(input.enabled)),

  connect: publicProcedure
    .input(z.object({ harness, allowTools: z.boolean().default(false), stopHook: z.boolean().default(false) }))
    .mutation(async ({ input }) => {
      const { url } = serverStatus()
      if (!url) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Turn on "Allow agents to connect" first' })
      await connect(input.harness, url, getToken(), { allowTools: input.allowTools, stopHook: input.stopHook })
    }),

  disconnect: publicProcedure.input(z.object({ harness })).mutation(({ input }) => disconnect(input.harness)),

  /** Every connected harness stops working until it is connected again. */
  rotateToken: publicProcedure.mutation(async () => {
    rotateToken()
    if (serverStatus().running) {
      await stopAgentServer()
      await startAgentServer()
    }
  }),
})

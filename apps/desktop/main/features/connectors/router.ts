import { z } from 'zod'
import { shell } from 'electron'
import { observable } from '@trpc/server/observable'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as connRepo from '~/shared/db/repository/connectors'
import { CONNECTOR_IDS, CONNECTOR_SPECS } from './specs'
import {
  forgetConnection,
  hasActiveConnection,
  invalidateConnectorSession,
  invokeCapability,
  notifyConnectorsChanged,
  onConnectorsChanged,
  revokeConnection,
} from './service'
import { cancelConnectFlow, getAuthStatus, openAuthUrl, startConnectFlow } from './flow'
import { ConnectorError, credentialFieldProblem, type ConnectorErrorKind, type ConnectorSpec } from './types'
import * as vault from './vault'

const connectorId = z.enum(CONNECTOR_IDS as [string, ...string[]])
const specOf = (id: string): ConnectorSpec => (CONNECTOR_SPECS as Record<string, ConnectorSpec>)[id]

function connectionView() {
  return connRepo.listConnections().map((c) => ({
    id: c.id,
    connectorId: c.connectorId,
    label: c.label,
    remoteId: c.remoteId,
    status: c.status,
    meta: JSON.parse(c.meta || '{}') as Record<string, unknown>,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }))
}

function appViews() {
  const apps: Record<string, { configured: boolean; fields: ReturnType<typeof vault.appCredentialStatus> }> = {}
  for (const id of CONNECTOR_IDS) {
    const spec = specOf(id)
    const fields = vault.appCredentialStatus(id, spec.appCredentialFields)
    const configured = spec.appCredentialFields.filter((f) => f.required).every((f) => fields.find((s) => s.key === f.key)?.set)
    apps[id] = { configured, fields }
  }
  return apps
}

function toTrpcError(err: unknown): never {
  if (err instanceof ConnectorError) {
    const code: Record<ConnectorErrorKind, TRPCError['code']> = {
      reauth: 'UNAUTHORIZED',
      unauthorized: 'UNAUTHORIZED',
      quota: 'FORBIDDEN',
      rate: 'TOO_MANY_REQUESTS',
      rejected: 'BAD_REQUEST',
      bad_request: 'BAD_REQUEST',
      network: 'INTERNAL_SERVER_ERROR',
      unsupported: 'METHOD_NOT_SUPPORTED',
    }
    throw new TRPCError({ code: code[err.kind], message: err.message })
  }
  throw err
}

export const connectorsRouter = router({
  /** Platform catalog for the wizard: ids only + runtime state (specs are imported by the renderer). */
  list: publicProcedure.query(() => ({ platforms: [...CONNECTOR_IDS], apps: appViews(), connections: connectionView() })),

  /** Live connection-status changes (sidebar YouTube entry visibility etc.). */
  events: publicProcedure.subscription(() =>
    observable<{ active: boolean }>((emit) => {
      const push = () => emit.next({ active: hasActiveConnection('youtube') })
      push()
      return onConnectorsChanged(push)
    }),
  ),

  setAppCredentials: publicProcedure.input(z.object({ connectorId, values: z.record(z.string(), z.string()) })).mutation(({ input }) => {
    const spec = specOf(input.connectorId)
    const previous = vault.getAppCredentials(input.connectorId) ?? {}
    const merged: Record<string, string> = { ...previous }
    for (const field of spec.appCredentialFields) {
      const raw = input.values[field.key]
      if (raw === undefined) continue
      const value = raw.trim()
      if (value) merged[field.key] = value
      else delete merged[field.key]
    }
    const problems = spec.appCredentialFields.map((f) => credentialFieldProblem(f, merged[f.key])).filter((p): p is string => Boolean(p))
    if (problems.length > 0) throw new TRPCError({ code: 'BAD_REQUEST', message: problems.join(' ') })
    vault.setAppCredentials(input.connectorId, merged)
    // Changing the app identity invalidates every token issued under the old one.
    if (JSON.stringify(previous) !== JSON.stringify(merged)) invalidateConnectorSession(input.connectorId)
    return appViews()[input.connectorId]
  }),

  clearAppCredentials: publicProcedure.input(z.object({ connectorId })).mutation(({ input }) => {
    vault.clearAppCredentials(input.connectorId)
    invalidateConnectorSession(input.connectorId)
    return appViews()[input.connectorId]
  }),

  /**
   * Starts OAuth and returns the authorize URL immediately (browser is opened
   * in the default browser by main); completion is polled with connectStatus.
   */
  startConnect: publicProcedure.input(z.object({ connectorId })).mutation(async ({ input }) => {
    try {
      return await startConnectFlow(input.connectorId)
    } catch (err) {
      toTrpcError(err)
    }
  }),

  connectStatus: publicProcedure.input(z.object({ connectorId })).query(({ input }) => getAuthStatus(input.connectorId)),

  openAuthUrl: publicProcedure.input(z.object({ connectorId })).mutation(({ input }) => {
    openAuthUrl(input.connectorId)
    return { ok: true }
  }),

  cancelConnect: publicProcedure.input(z.object({ connectorId })).mutation(({ input }) => {
    cancelConnectFlow(input.connectorId)
    return { ok: true }
  }),

  /** Opens the platform's developer-console doc link in the system browser (window.open is denied by the app). */
  openDocs: publicProcedure.input(z.object({ connectorId })).mutation(async ({ input }) => {
    const spec = specOf(input.connectorId)
    await shell.openExternal(spec.docsUrl)
    return { ok: true }
  }),

  disconnect: publicProcedure.input(z.object({ connectionId: z.number().int() })).mutation(async ({ input }) => {
    await revokeConnection(input.connectionId)
    forgetConnection(input.connectionId)
    vault.deleteCredential(input.connectionId)
    connRepo.deleteConnection(input.connectionId)
    notifyConnectorsChanged()
    return connectionView()
  }),

  /** The single capability entry point (UI, MCP agent, future auto-publish all call this). */
  invoke: publicProcedure
    .input(
      z.object({
        connectionId: z.number().int(),
        capability: z.string(),
        input: z.unknown().optional(),
        idempotencyKey: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const output = await invokeCapability({
          connectionId: input.connectionId,
          capability: input.capability,
          input: input.input ?? {},
          idempotencyKey: input.idempotencyKey,
        })
        return output
      } catch (err) {
        toTrpcError(err)
      }
    }),
})

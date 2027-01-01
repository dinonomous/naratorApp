import { z } from 'zod'
import { CONNECTOR_IDS, CONNECTOR_SPECS } from '~/features/connectors/specs'
import { caller, defineTool, type ToolDef } from '../tool'

/**
 * Social connectors (plan 38): one MCP tool per connector capability,
 * generated from the same specs the UI and main use. The tool's `kind` follows
 * the capability (`read` / `write` / `destructive`), so MCP clients can ask
 * for approval only where it matters — no generic "write" tool doing deletes.
 */

const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

const listConnections = defineTool({
  name: 'list_connections',
  title: 'List social connections',
  description:
    "The user's connected social accounts (YouTube etc.): connection id, status, remote account, and connector. " +
    'Use the connection id with the connector_<platform>_<capability> tools.',
  input: z.object({}),
  kind: 'read',
  run: async () => {
    const list = await caller().connectors.list()
    return {
      connections: list.connections.map((c) => ({
        connectionId: c.id,
        connectorId: c.connectorId,
        label: c.label,
        remoteId: c.remoteId,
        status: c.status,
        meta: c.meta,
      })),
    }
  },
})

const capabilityTools: ToolDef[] = CONNECTOR_IDS.flatMap((id) => {
  const spec = CONNECTOR_SPECS[id]
  return Object.entries(spec.capabilities).map(([capability, cap]) =>
    defineTool({
      name: `connector_${id}_${snake(capability)}`,
      title: `${spec.label}: ${capability}`,
      description: `${spec.description} ${cap.description} Use a connectionId from list_connections.`,
      input: z.object({
        connectionId: z.number().int().describe('From list_connections'),
        input: cap.input.describe(`Input for ${capability}`),
        idempotencyKey: z.string().optional().describe('Reuse the same key to avoid duplicate side effects'),
      }),
      kind: cap.destructive ? 'destructive' : cap.kind === 'read' ? 'read' : 'write',
      ...(cap.kind === 'write' ? { perMinute: 20 } : {}),
      run: async ({ connectionId, input, idempotencyKey }) =>
        caller().connectors.invoke({ connectionId, capability, input, idempotencyKey }),
    }),
  )
})

export const connectorTools: ToolDef[] = [listConnections, ...capabilityTools]

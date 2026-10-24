/**
 * The one error shape every MCP tool returns (docs/plans/desktop/23, Part E). A domain failure is a
 * tool result with `isError: true`, not a protocol error, so the harness's model reads it and fixes
 * its next call. Import-free: tools/checks/agentQueue.check.ts pins the mapping.
 */

export type ToolErrorCode = 'NOT_FOUND' | 'BAD_INPUT' | 'BUSY' | 'NOT_READY' | 'REJECTED_OUTPUT' | 'CANCELLED' | 'RATE_LIMITED' | 'INTERNAL'

export interface ToolError {
  code: ToolErrorCode
  message: string
  details?: Record<string, unknown>
}

/** Thrown by a tool handler to answer with a specific code. */
export class McpToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

/** tRPC's codes, as the procedures the tools wrap throw them. */
const TRPC_CODES: Record<string, ToolErrorCode> = {
  NOT_FOUND: 'NOT_FOUND',
  BAD_REQUEST: 'BAD_INPUT',
  PARSE_ERROR: 'BAD_INPUT',
  CONFLICT: 'BUSY',
  UNAUTHORIZED: 'NOT_READY',
  FORBIDDEN: 'NOT_READY',
  PRECONDITION_FAILED: 'NOT_READY',
  TOO_MANY_REQUESTS: 'RATE_LIMITED',
}

export function toToolError(err: unknown): ToolError {
  if (err instanceof McpToolError) return { code: err.code, message: err.message, ...(err.details && { details: err.details }) }
  const e = err as { name?: string; code?: unknown; message?: unknown; issues?: unknown; cause?: unknown } | null
  const message = typeof e?.message === 'string' && e.message ? e.message : String(err)
  if (e?.name === 'CancelledError') return { code: 'CANCELLED', message }
  // A zod failure: from our own parse, or wrapped by tRPC as a BAD_REQUEST's cause.
  const issues = (e?.issues ?? (e?.cause as { issues?: unknown } | undefined)?.issues) as
    Array<{ path?: unknown[]; message?: string }> | undefined
  if (Array.isArray(issues)) {
    return {
      code: 'BAD_INPUT',
      message: 'Invalid input',
      details: { issues: issues.map((i) => `${(i.path ?? []).join('.') || '(root)'}: ${i.message ?? 'invalid'}`) },
    }
  }
  if (typeof e?.code === 'string' && TRPC_CODES[e.code]) return { code: TRPC_CODES[e.code], message }
  // agentQueue's AgentQueueError carries NOT_FOUND too.
  if (e?.code === 'NOT_FOUND') return { code: 'NOT_FOUND', message }
  return { code: 'INTERNAL', message }
}

import { randomUUID } from 'node:crypto'
import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import log from '~/core/logger'
import { summarizeInput } from '~/core/logSummary'
import type { AppRouter } from '~/trpc/router'
import { McpToolError, toToolError } from './errors'
import { fitMcpImages } from './fitImages'
import type { McpBlock } from './content'

/**
 * The one wrapper every MCP tool goes through: run the handler, map any failure to the error envelope,
 * write one `[mcp]` line to main.log, and rate-limit what is expensive.
 *
 * Handlers call the app's own tRPC procedures through `caller()`, so a harness gets the same input
 * checks, guards and `[ipc]` audit line as the button that does the same thing.
 */

type Caller = ReturnType<AppRouter['createCaller']>
let appCaller: Caller | undefined

/** Set once by main.ts; injected because appRouter imports this folder's tRPC router. */
export function setCaller(caller: Caller): void {
  appCaller = caller
}

export function caller(): Caller {
  if (!appCaller) throw new Error('MCP tools used before main.ts set the tRPC caller')
  return appCaller
}

export interface ToolContext {
  /** Which harness is calling ("claude-code", "codex", …), from its User-Agent. */
  harness: string
}

/** A handler returns plain data (sent as JSON), or MCP content blocks when it carries images. */
export type ToolOutput = unknown | { content: McpBlock[] }

export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  name: string
  title: string
  description: string
  input: S
  /** readOnly = only reads; destructive = cannot be undone. Clients use these for approval prompts. */
  kind: 'read' | 'write' | 'destructive'
  /** Calls allowed per minute, for the tools that start paid or long work. */
  perMinute?: number
  run: (args: z.infer<S>, ctx: ToolContext) => ToolOutput | Promise<ToolOutput>
}

export function defineTool<S extends z.ZodObject>(def: ToolDef<S>): ToolDef<S> {
  return def
}

/** Wraps content blocks so `register` sends them as they are. */
export function blocks(content: McpBlock[]): { content: McpBlock[] } {
  return { content }
}

const recentCalls = new Map<string, number[]>()

function rateLimit(name: string, perMinute: number): void {
  const now = Date.now()
  const calls = (recentCalls.get(name) ?? []).filter((t) => now - t < 60_000)
  if (calls.length >= perMinute) {
    throw new McpToolError('RATE_LIMITED', `${name} is limited to ${perMinute} calls a minute`, {
      retryAfterSeconds: Math.ceil((60_000 - (now - calls[0])) / 1000),
    })
  }
  calls.push(now)
  recentCalls.set(name, calls)
}

async function toResult(out: ToolOutput) {
  if (out && typeof out === 'object' && 'content' in out && Array.isArray(out.content))
    return { content: await fitMcpImages(out.content as McpBlock[]) }
  const value = out ?? { ok: true }
  // structuredContent must be an object; the same JSON as text is the spec's rule for older clients.
  const structured = typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : { result: value }
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: structured }
}

export function register(server: McpServer, defs: ToolDef[], ctx: ToolContext): void {
  for (const def of defs) {
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        inputSchema: def.input,
        annotations: {
          title: def.title,
          readOnlyHint: def.kind === 'read',
          destructiveHint: def.kind === 'destructive',
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        const started = Date.now()
        try {
          if (def.perMinute) rateLimit(def.name, def.perMinute)
          const result = await toResult(await def.run(args as never, ctx))
          log.info(`[mcp] ${def.name} ${Date.now() - started}ms ok client=${ctx.harness} ${summarizeInput(args)}`.trimEnd())
          return result
        } catch (err) {
          const error = toToolError(err)
          const line = `[mcp] ${def.name} ${Date.now() - started}ms ${error.code} client=${ctx.harness}: ${error.message}`
          if (error.code === 'INTERNAL') log.error(line, err)
          else log.warn(line)
          return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(error) }] }
        }
      },
    )
  }
}

// --- background tasks -------------------------------------------------------------------------------
// An action whose model calls come back to the harness must not block on them: the harness would wait
// on itself. It returns a taskId at once; get_task reads the outcome.

interface Task {
  key: string
  status: 'running' | 'done' | 'failed'
  result?: unknown
  error?: string
  finishedAt?: number
}

const tasks = new Map<string, Task>()
const TASK_RETENTION_MS = 60 * 60_000

/** Starts `work` in the background. One task per `key` at a time (one intro per range, …). */
export function startTask(key: string, work: () => Promise<unknown>): { taskId: string } {
  const now = Date.now()
  for (const [id, task] of tasks) if (task.finishedAt && now - task.finishedAt > TASK_RETENTION_MS) tasks.delete(id)
  const running = [...tasks.entries()].find(([, t]) => t.key === key && t.status === 'running')
  if (running) throw new McpToolError('BUSY', `${key} is already running`, { taskId: running[0] })

  const taskId = randomUUID()
  const task: Task = { key, status: 'running' }
  tasks.set(taskId, task)
  work().then(
    (result) => Object.assign(task, { status: 'done', result, finishedAt: Date.now() }),
    (err) => {
      log.warn(`[mcp] task ${key} failed:`, err)
      Object.assign(task, { status: 'failed', error: toToolError(err).message, finishedAt: Date.now() })
    },
  )
  return { taskId }
}

/** Whether a task with this key is running now (a short's render, whose status the row only shows once it is under way). */
export const isTaskRunning = (key: string): boolean => [...tasks.values()].some((t) => t.key === key && t.status === 'running')

export const runningTaskCount = (): number => [...tasks.values()].filter((t) => t.status === 'running').length

export const runningTaskIds = (): string[] => [...tasks.entries()].filter(([, t]) => t.status === 'running').map(([id]) => id)

export function getTask(taskId: string): Omit<Task, 'finishedAt'> {
  const task = tasks.get(taskId)
  if (!task) throw new McpToolError('NOT_FOUND', `No task ${taskId} (tasks are kept an hour, and not across a restart)`)
  return { key: task.key, status: task.status, result: task.result, error: task.error }
}

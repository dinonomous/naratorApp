import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { app } from 'electron'
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node'
import log from '~/core/logger'
import * as settingsRepo from '~/shared/db/repository/appSettings'
import { openSecret, sealSecret, type StoredSecret } from '~/shared/settings/secrets'
import { agentQueue } from '~/shared/llm/agentQueue'
import { CLIENT_HEADER } from './harness'
import { isDevBuild } from '~/features/labelling/dev'
import { instructionsFor, registerPrompts } from './prompts'
import { register, type ToolDef } from './tool'
import { actionTools } from './tools/actions'
import { queueTools } from './tools/queue'
import { libraryTools } from './tools/library'
import { seriesJobTools } from './tools/seriesJobs'
import { shortTools } from './tools/shorts'
import { speakerTools } from './tools/speakers'
import { stateTools } from './tools/state'
import { connectorTools } from './tools/connectors'
import { publishingTools } from './tools/publishing'

/**
 * The agent server (plan 23, in git history): MCP over Streamable HTTP on
 * 127.0.0.1, off until the user turns it on in Settings → Agents. Every request passes, in order:
 * the Host guard and the Origin guard (DNS rebinding), then the bearer token (constant-time, on every
 * request: sessions never authenticate), then the SDK. The SDK serves each request from a fresh
 * McpServer (stateless), so no state lives here but the harness's last-seen time.
 */

const MCP_PORT = 47123
const MCP_PATH = '/mcp'
const TOKEN_KEY = 'mcp.token'
const ENABLED_KEY = 'mcp.enabled'

const TOOLS = [
  ...stateTools,
  ...queueTools,
  ...actionTools,
  ...seriesJobTools,
  ...libraryTools,
  ...shortTools,
  ...connectorTools,
  ...publishingTools,
] as ToolDef[]

let server: http.Server | null = null
let port: number | null = null
/** Harness name → last request time, for Settings' "Connected · last seen". */
const lastSeen = new Map<string, number>()

// --- token --------------------------------------------------------------------------------------------

/** The bearer token harnesses present. Made once, sealed like the API keys, kept across restarts. */
export function getToken(): string {
  const raw = settingsRepo.getSetting(TOKEN_KEY)
  if (raw) return openSecret(JSON.parse(raw) as StoredSecret)
  return rotateToken()
}

/** A new token: every connected harness has to be connected again. */
export function rotateToken(): string {
  const token = randomBytes(32).toString('base64url')
  settingsRepo.setSetting(TOKEN_KEY, JSON.stringify(sealSecret(token)))
  return token
}

const digest = (value: string) => createHash('sha256').update(value).digest()

function authorized(req: http.IncomingMessage, token: string): boolean {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
  // Equal-length digests, so neither the comparison nor its length leaks anything about the token.
  return Boolean(match) && timingSafeEqual(digest(match![1]), digest(token))
}

/**
 * Who is calling: Connect's own header first, else the User-Agent ("claude-code/2.1.0 (…)" → "claude-code").
 * Only a label (logs, the usage ledger, Settings' "last call"), never used to authorize anything.
 */
function harnessName(client: string | null | undefined, userAgent: string | null | undefined): string {
  const named = /^[a-z0-9._-]{1,40}$/i.exec(client ?? '')?.[0]
  if (named) return named.toLowerCase()
  const ua = (userAgent ?? '').toLowerCase()
  if (ua.includes('claude')) return 'claude-code'
  if (ua.includes('codex')) return 'codex'
  if (ua.includes('opencode')) return 'opencode'
  return /^[a-z0-9._-]+/.exec(ua)?.[0]?.slice(0, 40) || 'agent'
}

// --- server -------------------------------------------------------------------------------------------

function buildServer(harness: string): McpServer {
  const mcp = new McpServer({ name: 'narrator', version: app.getVersion() }, { instructions: instructionsFor(harness) })
  register(mcp, isDevBuild() ? [...TOOLS, ...speakerTools] : TOOLS, { harness })
  registerPrompts(mcp)
  return mcp
}

export function isEnabled(): boolean {
  return settingsRepo.getSetting(ENABLED_KEY) === 'true'
}

export async function setEnabled(enabled: boolean): Promise<void> {
  settingsRepo.setSetting(ENABLED_KEY, String(enabled))
  if (enabled) await startAgentServer()
  else await stopAgentServer()
}

export async function startAgentServer(): Promise<number> {
  if (server && port) return port
  const token = getToken()
  const handler = createMcpHandler(
    ({ requestInfo }) => buildServer(harnessName(requestInfo?.headers.get(CLIENT_HEADER), requestInfo?.headers.get('user-agent'))),
    {
      onerror: (err) => log.warn('[mcp] request error:', err),
    },
  )
  const serve = toNodeHandler(handler, { onerror: (err) => log.error('[mcp] handler failed:', err) })
  const validHost = localhostHostValidation()
  const validOrigin = localhostOriginValidation()

  const next = http.createServer((req, res) => {
    if (!validHost(req, res) || !validOrigin(req, res)) return
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== MCP_PATH) {
      res.writeHead(404).end()
      return
    }
    const harness = harnessName(req.headers[CLIENT_HEADER.toLowerCase()] as string | undefined, req.headers['user-agent'])
    if (!authorized(req, token)) {
      log.warn(`[mcp] 401 from ${harness}`)
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer', 'Content-Type': 'application/json' }).end('{"error":"invalid_token"}')
      return
    }
    lastSeen.set(harness, Date.now())
    void serve(req, res)
  })

  port = await listen(next, MCP_PORT).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'EADDRINUSE') throw err
    // Something else holds the fixed port: take any free one, and Settings says to reconnect.
    log.warn(`[mcp] port ${MCP_PORT} is taken; using a free port (harnesses must reconnect)`)
    return listen(next, 0)
  })
  server = next
  log.info(`[mcp] agent server listening on 127.0.0.1:${port}${MCP_PATH}`)
  return port
}

function listen(target: http.Server, wanted: number): Promise<number> {
  return new Promise((resolve, reject) => {
    target.once('error', reject)
    target.listen(wanted, '127.0.0.1', () => {
      target.off('error', reject)
      resolve((target.address() as AddressInfo).port)
    })
  })
}

async function closeAgentServer(): Promise<void> {
  const closing = server
  server = null
  port = null
  if (!closing) return
  closing.closeAllConnections()
  await new Promise<void>((resolve) => closing.close(() => resolve()))
  log.info('[mcp] agent server stopped')
}

export async function stopAgentServer(): Promise<void> {
  agentQueue.rejectAll('The agent server was switched off')
  await closeAgentServer()
}

/** Re-read the bearer token without cancelling in-flight model requests (used after Renew token). */
export async function restartAgentServer(): Promise<number> {
  await closeAgentServer()
  return startAgentServer()
}

export function serverStatus() {
  return {
    enabled: isEnabled(),
    running: server !== null,
    port,
    url: port ? `http://127.0.0.1:${port}${MCP_PATH}` : null,
    /** True when the fixed port was taken and harnesses registered on it can't reach this one. */
    portMoved: port !== null && port !== MCP_PORT,
    lastSeen: Object.fromEntries(lastSeen),
  }
}

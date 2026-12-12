import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import log from '~/core/logger'
import { CLIENT_HEADER } from './server'
import { SERVER_NAME, codexHome, installStopHook, removeStopHook, stopHookState, type Harness, type StopHookState } from './stopHook'

/**
 * Registers this app with a harness by running the harness's OWN command (`claude mcp add`, `codex mcp
 * add`) through execFile, never a shell, so the user types nothing. The token lands in the harness's
 * user config (~/.claude.json, ~/.codex/config.toml), readable only by the same OS user: the standard
 * for a local MCP server, and Settings says so.
 */

const run = promisify(execFile)
export type { Harness }

const BIN: Record<Harness, string> = { 'claude-code': 'claude', codex: 'codex' }

/**
 * A GUI app on macOS/Linux starts with a bare PATH that misses where these CLIs install (npm global,
 * ~/.local/bin, Homebrew), so those are added before looking.
 */
function searchPath(): string {
  const home = os.homedir()
  const extra = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    process.platform === 'win32' ? path.join(process.env.APPDATA ?? '', 'npm') : '',
  ]
  // nvm installs per Node version; take every one so a global CLI is found whichever is active.
  const nvm = path.join(home, '.nvm', 'versions', 'node')
  try {
    for (const version of fs.readdirSync(nvm)) extra.push(path.join(nvm, version, 'bin'))
  } catch {
    // no nvm
  }
  return [...(process.env.PATH ?? '').split(path.delimiter), ...extra].filter(Boolean).join(path.delimiter)
}

/** The CLI's full path, or null when this harness isn't installed. */
function findBin(harness: Harness): string | null {
  const names = process.platform === 'win32' ? [`${BIN[harness]}.cmd`, `${BIN[harness]}.exe`] : [BIN[harness]]
  for (const dir of searchPath().split(path.delimiter)) {
    for (const name of names) {
      const full = path.join(dir, name)
      try {
        fs.accessSync(full, fs.constants.X_OK)
        return full
      } catch {
        // not here
      }
    }
  }
  return null
}

async function exec(bin: string, args: string[]): Promise<string> {
  // A .cmd shim on Windows only runs through cmd.exe; every argument here is ours, never user text.
  const shell = bin.endsWith('.cmd')
  const argv = shell ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args
  const { stdout } = await run(bin, argv, { env: { ...process.env, PATH: searchPath() }, timeout: 30_000, shell })
  return stdout
}

const codexConfig = () => path.join(codexHome(), 'config.toml')
const claudeSettings = () => path.join(os.homedir(), '.claude', 'settings.json')

type HarnessState = { installed: boolean; connected: boolean; stopHook: StopHookState }

/** Whether each harness is installed, has this server registered, and has the Stop hook (stopHook.ts). */
export async function harnessStatus(): Promise<Record<Harness, HarnessState>> {
  const out = {} as Record<Harness, HarnessState>
  for (const harness of Object.keys(BIN) as Harness[]) {
    const bin = findBin(harness)
    let connected = false
    if (bin) {
      try {
        await exec(bin, ['mcp', 'get', SERVER_NAME])
        connected = true
      } catch {
        // `mcp get` exits non-zero when the server isn't registered
      }
    }
    out[harness] = { installed: Boolean(bin), connected, stopHook: stopHookState(harness) }
  }
  return out
}

/** The exact command Connect runs, with the token masked: the dialog shows it before running. */
export function connectCommand(harness: Harness, url: string): string {
  return harness === 'claude-code'
    ? `claude mcp add --scope user --transport http ${SERVER_NAME} ${url} --header "Authorization: Bearer ••••" --header "${CLIENT_HEADER}: claude-code"`
    : `codex mcp add ${SERVER_NAME} --url ${url}   (+ the token as http_headers in ~/.codex/config.toml)`
}

export async function connect(
  harness: Harness,
  url: string,
  token: string,
  opts: { allowTools?: boolean; stopHook?: boolean } = {},
): Promise<void> {
  const bin = findBin(harness)
  if (!bin) throw new Error(`${BIN[harness]} was not found on this computer`)
  // Re-registering replaces a stale entry (old port, rotated token).
  await exec(bin, ['mcp', 'remove', ...(harness === 'claude-code' ? ['--scope', 'user'] : []), SERVER_NAME]).catch(() => {})
  if (harness === 'claude-code') {
    await exec(bin, [
      'mcp',
      'add',
      '--scope',
      'user',
      '--transport',
      'http',
      SERVER_NAME,
      url,
      '--header',
      `Authorization: Bearer ${token}`,
      '--header',
      `${CLIENT_HEADER}: claude-code`,
    ])
    if (opts.allowTools) allowClaudeTools()
  } else {
    await exec(bin, ['mcp', 'add', SERVER_NAME, '--url', url])
    addCodexHeader(token)
  }
  if (opts.stopHook) installStopHook(harness)
  log.info(`[mcp] connected ${harness} → ${url}${opts.stopHook ? ' (+ Stop hook)' : ''}`)
}

/** Startup: a Claude Code hook the user already opted into, but from an older version, is rewritten in place (Codex needs its own /hooks approval, so it is left). */
export function upgradeStopHook(): void {
  try {
    if (stopHookState('claude-code') !== 'outdated') return
    installStopHook('claude-code')
    log.info("[mcp] upgraded Claude Code's Stop hook to the current form")
  } catch (err) {
    log.warn("[mcp] could not upgrade Claude Code's Stop hook:", err)
  }
}

export async function disconnect(harness: Harness): Promise<void> {
  const bin = findBin(harness)
  if (!bin) return
  await exec(bin, ['mcp', 'remove', ...(harness === 'claude-code' ? ['--scope', 'user'] : []), SERVER_NAME])
  // The hook calls a server that is no longer registered; the harness would only log an error on every stop.
  try {
    removeStopHook(harness)
  } catch (err) {
    log.warn(`[mcp] could not remove ${harness}'s Stop hook:`, err)
  }
  log.info(`[mcp] disconnected ${harness}`)
}

/**
 * `codex mcp add` takes a bearer token only from an env var, which a GUI-launched Codex wouldn't have, so
 * the header goes into the server's own block of config.toml (`http_headers`, verified with `codex mcp get`).
 */
function addCodexHeader(token: string): void {
  const file = codexConfig()
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  const start = lines.findIndex((l) => l.trim() === `[mcp_servers.${SERVER_NAME}]`)
  if (start < 0) throw new Error(`codex mcp add did not write [mcp_servers.${SERVER_NAME}] to ${file}`)
  let end = lines.findIndex((l, i) => i > start && l.trim().startsWith('['))
  if (end < 0) end = lines.length
  const block = lines.slice(start + 1, end).filter((l) => !l.trim().startsWith('http_headers'))
  block.unshift(`http_headers = { "Authorization" = "Bearer ${token}", "${CLIENT_HEADER}" = "codex" }`)
  lines.splice(start + 1, end - start - 1, ...block)
  fs.writeFileSync(file, lines.join('\n'), { mode: 0o600 })
}

/**
 * Lets Claude Code call this server's tools without asking each time (`mcp__narrator` in its user
 * permissions). Only on the user's explicit opt-in in the Connect dialog: it changes the harness's own
 * settings. Without it, a run waits on every approval prompt nobody answers.
 */
function allowClaudeTools(): void {
  const file = claudeSettings()
  let settings: { permissions?: { allow?: string[] } } = {}
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Could not read ${file}: ${err}`)
  }
  const allow = settings.permissions?.allow ?? []
  const rule = `mcp__${SERVER_NAME}`
  if (allow.includes(rule)) return
  settings.permissions = { ...settings.permissions, allow: [...allow, rule] }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`)
}

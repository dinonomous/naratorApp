import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import log from '~/core/logger'
import { HARNESSES, supportsStopHook, type Harness, type HarnessDriver, type HarnessRun } from './harness'
import * as claudeCode from './harnesses/claudeCode'
import * as codex from './harnesses/codex'
import * as opencode from './harnesses/opencode'
import { installStopHook, removeStopHook, stopHookState, type StopHookState } from './stopHook'

/**
 * Registers this app with a harness by running the harness's OWN command (`claude mcp add`, `codex mcp
 * add`, `opencode mcp add`) through execFile, never a shell, so the user types nothing. The token lands
 * in the harness's user config (~/.claude.json, ~/.codex/config.toml, ~/.config/opencode/opencode.jsonc),
 * readable only by the same OS user: the standard for a local MCP server, and Settings says so. Each
 * harness's CLI/config quirks live in harnesses/<id>.ts; this file only finds the CLI and drives it.
 */

const run = promisify(execFile)
const DRIVERS: Record<Harness, HarnessDriver> = { 'claude-code': claudeCode, codex, opencode }

/**
 * A GUI app on macOS/Linux starts with a bare PATH that misses where these CLIs install (npm global,
 * ~/.local/bin, Homebrew), so those are added before looking.
 */
function searchPath(): string {
  const home = os.homedir()
  const extra = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.opencode', 'bin'),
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
function findBin(bin: string): string | null {
  const names = process.platform === 'win32' ? [`${bin}.cmd`, `${bin}.exe`] : [bin]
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

async function exec(bin: string, args: string[], timeout = 30_000): Promise<string> {
  // A .cmd shim on Windows only runs through cmd.exe; every argument here is ours, never user text.
  const shell = bin.endsWith('.cmd')
  const argv = shell ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args
  const { stdout } = await run(bin, argv, { env: { ...process.env, PATH: searchPath() }, timeout, shell })
  return stdout
}

const PROBE_TIMEOUT_MS = 5_000
const probeRun: HarnessRun = (bin, args) => exec(bin, args, PROBE_TIMEOUT_MS)

type HarnessState = { installed: boolean; connected: boolean; stopHook: StopHookState | null }

/** Whether each harness is installed, has this server registered, and has the Stop hook (stopHook.ts). */
export async function harnessStatus(): Promise<Record<Harness, HarnessState>> {
  const entries = await Promise.all(
    HARNESSES.map(async (harness) => {
      const driver = DRIVERS[harness]
      const bin = findBin(driver.bin)
      let connected = false
      if (bin) {
        try {
          connected = await driver.connected(bin, probeRun)
        } catch {
          // the harness CLI exits non-zero when the server isn't registered
        }
      }
      return [
        harness,
        {
          installed: Boolean(bin),
          connected,
          stopHook: supportsStopHook(harness) ? stopHookState(harness) : null,
        },
      ] as const
    }),
  )
  return Object.fromEntries(entries) as Record<Harness, HarnessState>
}

/** The exact command Connect runs, with the token masked: the dialog shows it before running. */
export function connectCommand(harness: Harness, url: string): string {
  return DRIVERS[harness].command(url)
}

export async function connect(
  harness: Harness,
  url: string,
  token: string,
  opts: { allowTools?: boolean; stopHook?: boolean } = {},
): Promise<void> {
  const driver = DRIVERS[harness]
  const bin = findBin(driver.bin)
  if (!bin) throw new Error(`${driver.bin} was not found on this computer`)
  await driver.connect(bin, exec, { url, token, allowTools: opts.allowTools })
  const hook = Boolean(opts.stopHook) && supportsStopHook(harness)
  if (hook) installStopHook(harness)
  log.info(`[mcp] connected ${harness} → ${url}${hook ? ' (+ Stop hook)' : ''}`)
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
  const bin = findBin(DRIVERS[harness].bin)
  if (!bin) return
  await DRIVERS[harness].disconnect(bin, exec)
  // The hook calls a server that is no longer registered; the harness would only log an error on every stop.
  if (supportsStopHook(harness)) {
    try {
      removeStopHook(harness)
    } catch (err) {
      log.warn(`[mcp] could not remove ${harness}'s Stop hook:`, err)
    }
  }
  log.info(`[mcp] disconnected ${harness}`)
}

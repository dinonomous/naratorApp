import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CLIENT_HEADER, SERVER_NAME, type HarnessDriver } from '../harness'

export const bin = 'claude'

export const command: HarnessDriver['command'] = (url) =>
  `claude mcp add --scope user --transport http ${SERVER_NAME} ${url} --header "Authorization: Bearer ••••" --header "${CLIENT_HEADER}: claude-code"`

export const connected: HarnessDriver['connected'] = async (pathToBin, run) => {
  await run(pathToBin, ['mcp', 'get', SERVER_NAME])
  return true
}

export const connect: HarnessDriver['connect'] = async (pathToBin, run, { url, token, allowTools }) => {
  // Re-registering replaces a stale entry (old port, rotated token).
  await run(pathToBin, ['mcp', 'remove', '--scope', 'user', SERVER_NAME]).catch(() => {})
  await run(pathToBin, [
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
  if (allowTools) allowClaudeTools()
}

export const disconnect: HarnessDriver['disconnect'] = async (pathToBin, run) => {
  await run(pathToBin, ['mcp', 'remove', '--scope', 'user', SERVER_NAME])
}

const claudeSettings = () => path.join(os.homedir(), '.claude', 'settings.json')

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

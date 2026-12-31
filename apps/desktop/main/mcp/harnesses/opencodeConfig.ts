import fs from 'node:fs'
import path from 'node:path'
import { applyEdits, modify, parse } from 'jsonc-parser'
import { SERVER_NAME } from '../harness'

/**
 * OpenCode keeps its global config in ~/.config/opencode/opencode.json(c); `opencode mcp add --global`
 * writes the entry, then we add the two fields its CLI has no flag for (bearer auth, direct tools) and
 * remove the entry on Disconnect. Edits go through jsonc-parser so comments and other servers survive.
 */

const CONFIG_NAMES = ['opencode.jsonc', 'opencode.json']

function configFiles(dir: string): string[] {
  return CONFIG_NAMES.map((name) => path.join(dir, name)).filter((file) => fs.existsSync(file))
}

function hasServer(text: string): boolean {
  const config = parse(text) as { mcp?: { servers?: Record<string, unknown> } } | undefined
  return Boolean(config?.mcp?.servers && Object.prototype.hasOwnProperty.call(config.mcp.servers, SERVER_NAME))
}

function formatOptions(text: string) {
  const line = text.split(/\r?\n/).find((l) => /^\s+"/.test(l)) ?? ''
  const indent = line.match(/^\s*/)?.[0] ?? '  '
  return {
    insertSpaces: !indent.includes('\t'),
    tabSize: indent.includes('\t') ? 1 : indent.length || 2,
    eol: text.includes('\r\n') ? '\r\n' : '\n',
  }
}

function edit(text: string, value: unknown, key?: string): string {
  const target = key ? ['mcp', 'servers', SERVER_NAME, key] : ['mcp', 'servers', SERVER_NAME]
  const edits = modify(text, target, value, { formattingOptions: formatOptions(text) })
  return applyEdits(text, edits)
}

/** Whether the global OpenCode config has this app registered. */
export function opencodeHasServer(configDir: string): boolean {
  return configFiles(configDir).some((file) => {
    try {
      return hasServer(fs.readFileSync(file, 'utf8'))
    } catch {
      return false
    }
  })
}

/** `opencode mcp add` wrote the server; add oauth:false and codemode:false so it uses the bearer header directly. */
export function opencodePatchServer(configDir: string): void {
  let found = false
  for (const file of configFiles(configDir)) {
    const text = fs.readFileSync(file, 'utf8')
    if (!hasServer(text)) continue
    found = true
    const next = edit(edit(text, false, 'oauth'), false, 'codemode')
    if (next !== text) fs.writeFileSync(file, next)
    // `opencode mcp add` can create this file with the account's umask (e.g. 0664); the token is a secret.
    fs.chmodSync(file, 0o600)
  }
  if (!found) throw new Error(`opencode mcp add did not write mcp.servers.${SERVER_NAME} under ${configDir}`)
}

/** Disconnect: delete only this app's server entry, leaving the rest of the JSONC file alone. */
export function opencodeRemoveServer(configDir: string): void {
  for (const file of configFiles(configDir)) {
    const text = fs.readFileSync(file, 'utf8')
    if (!hasServer(text)) continue
    let next = edit(text, undefined)
    const config = parse(next) as { mcp?: { servers?: Record<string, unknown> } } | undefined
    if (config?.mcp?.servers && Object.keys(config.mcp.servers).length === 0) {
      next = applyEdits(next, modify(next, ['mcp', 'servers'], undefined, { formattingOptions: formatOptions(next) }))
      const after = parse(next) as { mcp?: Record<string, unknown> } | undefined
      if (after?.mcp && Object.keys(after.mcp).length === 0) {
        next = applyEdits(next, modify(next, ['mcp'], undefined, { formattingOptions: formatOptions(next) }))
      }
    }
    if (next !== text) fs.writeFileSync(file, next)
  }
}

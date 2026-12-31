import fs from 'node:fs'
import path from 'node:path'
import { CLIENT_HEADER, SERVER_NAME, type HarnessDriver } from '../harness'
import { codexHome } from '../stopHook'

export const bin = 'codex'

export const command: HarnessDriver['command'] = (url) =>
  `codex mcp add ${SERVER_NAME} --url ${url}   (+ the token as http_headers in ~/.codex/config.toml)`

export const connected: HarnessDriver['connected'] = async (pathToBin, run) => {
  await run(pathToBin, ['mcp', 'get', SERVER_NAME])
  return true
}

export const connect: HarnessDriver['connect'] = async (pathToBin, run, { url, token }) => {
  // Re-registering replaces a stale entry (old port, rotated token).
  await run(pathToBin, ['mcp', 'remove', SERVER_NAME]).catch(() => {})
  await run(pathToBin, ['mcp', 'add', SERVER_NAME, '--url', url])
  addCodexHeader(token)
}

export const disconnect: HarnessDriver['disconnect'] = async (pathToBin, run) => {
  await run(pathToBin, ['mcp', 'remove', SERVER_NAME])
}

const codexConfig = () => path.join(codexHome(), 'config.toml')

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
  fs.chmodSync(file, 0o600)
}

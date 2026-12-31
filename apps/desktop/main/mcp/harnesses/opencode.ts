import { CLIENT_HEADER, SERVER_NAME, type HarnessDriver, type HarnessRun } from '../harness'
import { opencodeHasServer, opencodePatchServer, opencodeRemoveServer } from './opencodeConfig'

export const bin = 'opencode'

export const command: HarnessDriver['command'] = (url) =>
  `opencode mcp add ${SERVER_NAME} --global --url ${url} --header "Authorization=Bearer ••••" --header "${CLIENT_HEADER}=opencode"   (+ oauth: false, codemode: false in its config)`

/** OpenCode's global config directory (opencode.json or opencode.jsonc inside it), without starting its server. */
async function configDir(pathToBin: string, run: HarnessRun): Promise<string> {
  return (await run(pathToBin, ['debug', 'paths', 'config'])).trim()
}

export const connected: HarnessDriver['connected'] = async (pathToBin, run) => opencodeHasServer(await configDir(pathToBin, run))

export const connect: HarnessDriver['connect'] = async (pathToBin, run, { url, token }) => {
  // `opencode mcp add` overwrites an existing entry; the CLI has no flags for oauth/codemode.
  await run(pathToBin, [
    'mcp',
    'add',
    SERVER_NAME,
    '--global',
    '--url',
    url,
    '--header',
    `Authorization=Bearer ${token}`,
    '--header',
    `${CLIENT_HEADER}=opencode`,
  ])
  opencodePatchServer(await configDir(pathToBin, run))
}

export const disconnect: HarnessDriver['disconnect'] = async (pathToBin, run) => {
  opencodeRemoveServer(await configDir(pathToBin, run))
}

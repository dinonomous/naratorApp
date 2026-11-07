import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * The harness's Stop hook (docs/plans/desktop/27). When the harness is about to end its turn it calls our
 * `stop_check` tool, which blocks the stop while a run it started still needs answers. One handler for both
 * harnesses (`mcp_tool`: the harness calls the tool itself, no shell), written into the harness's OWN settings by
 * Connect, on the user's opt-in. Codex runs a hook only after the user approves it in `/hooks`; the app never
 * approves for them, it only reads whether they did. The JSON editing is pure (tools/checks/stopHook.check.ts).
 */

export const SERVER_NAME = 'narrator'
export type Harness = 'claude-code' | 'codex'
export type StopHookState = 'off' | 'needs-approval' | 'on'

type Handler = { type?: string; server?: string; tool?: string }
type Group = { matcher?: string; hooks?: Handler[] }
export type HookSettings = { hooks?: Record<string, Group[]> } & Record<string, unknown>

const isOurs = (h: Handler) => h.type === 'mcp_tool' && h.server === SERVER_NAME && h.tool === 'stop_check'

/** Where our handler sits under Stop, as [group, handler] (the indices Codex keys its approval by), or null. */
export function findStopHook(settings: HookSettings): [number, number] | null {
  const groups = settings.hooks?.Stop ?? []
  for (let g = 0; g < groups.length; g++) {
    const h = (groups[g].hooks ?? []).findIndex(isOurs)
    if (h >= 0) return [g, h]
  }
  return null
}

/** Adds our handler as its own Stop group, leaving every other hook as it was. */
export function withStopHook(settings: HookSettings): HookSettings {
  if (findStopHook(settings)) return settings
  const hooks = settings.hooks ?? {}
  return {
    ...settings,
    hooks: { ...hooks, Stop: [...(hooks.Stop ?? []), { hooks: [{ type: 'mcp_tool', server: SERVER_NAME, tool: 'stop_check' }] }] },
  }
}

export function withoutStopHook(settings: HookSettings): HookSettings {
  if (!settings.hooks?.Stop) return settings
  const { Stop, ...rest } = settings.hooks
  const kept = Stop.map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length > 0)
  return { ...settings, hooks: kept.length ? { ...rest, Stop: kept } : rest }
}

/** Codex records the user's approval of a hook as `[hooks.state."<file>:stop:<group>:<handler>"]` in config.toml. */
export function codexApproved(configToml: string, hooksFile: string, [g, h]: [number, number]): boolean {
  // TOML escapes backslashes, so a Windows path appears doubled.
  return [hooksFile, hooksFile.replace(/\\/g, '\\\\')].some((f) => configToml.includes(`[hooks.state."${f}:stop:${g}:${h}"]`))
}

/** What the harness should tell the user, or null when the hook is on. */
export function stopHookAdvice(harness: Harness, state: StopHookState): string | null {
  if (state === 'on') return null
  if (state === 'needs-approval')
    return 'Narrator’s Stop hook is installed but Codex has not approved it: ask the user to type /hooks in Codex and approve it (once).'
  return (
    'Narrator’s optional Stop hook is off: a safety net that keeps you working if you try to stop mid-run. To add it, ' +
    `the user opens Narrator → Settings → Agents and presses Reconnect on ${harness === 'codex' ? 'Codex' : 'Claude Code'} ` +
    'with "Keep working until the run is done" ticked.'
  )
}

// --- the files --------------------------------------------------------------------------------------------

export const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex')

const hooksFile = (harness: Harness) =>
  harness === 'claude-code' ? path.join(os.homedir(), '.claude', 'settings.json') : path.join(codexHome(), 'hooks.json')

function read(file: string): HookSettings {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw new Error(`Could not read ${file}: ${err}`)
  }
}

function write(file: string, settings: HookSettings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`)
}

export function installStopHook(harness: Harness): void {
  const file = hooksFile(harness)
  write(file, withStopHook(read(file)))
}

export function removeStopHook(harness: Harness): void {
  const file = hooksFile(harness)
  const settings = read(file)
  if (findStopHook(settings)) write(file, withoutStopHook(settings))
}

export function stopHookState(harness: Harness): StopHookState {
  const file = hooksFile(harness)
  let at: [number, number] | null
  try {
    at = findStopHook(read(file))
  } catch {
    return 'off'
  }
  if (!at) return 'off'
  if (harness === 'claude-code') return 'on'
  try {
    return codexApproved(fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8'), file, at) ? 'on' : 'needs-approval'
  } catch {
    return 'needs-approval'
  }
}

/** The calling harness's hook, for the tools that report it (get_app_status, start_chapter_run). */
export function stopHookFor(client: string): { state: StopHookState; advice: string | null } | undefined {
  if (client !== 'claude-code' && client !== 'codex') return undefined
  const state = stopHookState(client)
  return { state, advice: stopHookAdvice(client, state) }
}

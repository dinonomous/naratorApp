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
export const HARNESSES = ['claude-code', 'codex'] as const
export type Harness = (typeof HARNESSES)[number]
/** 'outdated' = a hook from before it passed the session's transcript: it no longer blocks anyone until reconnected. */
export type StopHookState = 'off' | 'needs-approval' | 'outdated' | 'on'

/**
 * What our hook hands stop_check: the stopping session's own transcript. Both harnesses fill `${…}` from the Stop
 * hook's input (Claude Code and Codex both carry transcript_path). stop_check blocks only a session whose transcript
 * holds the run it started or a request it was given, so other sessions on the machine are never pulled in.
 */
export const HOOK_INPUT = { transcript_path: '${transcript_path}' }

type Handler = { type?: string; server?: string; tool?: string; input?: Record<string, string> }
type Group = { matcher?: string; hooks?: Handler[] }
export type HookSettings = { hooks?: Record<string, Group[]> } & Record<string, unknown>

const isOurs = (h: Handler) => h.type === 'mcp_tool' && h.server === SERVER_NAME && h.tool === 'stop_check'
const OURS: Handler = { type: 'mcp_tool', server: SERVER_NAME, tool: 'stop_check', input: HOOK_INPUT }
const isCurrent = (h: Handler) => h.input?.transcript_path === HOOK_INPUT.transcript_path

/** Our handler is installed but from before HOOK_INPUT. */
export function stopHookOutdated(settings: HookSettings): boolean {
  const at = findStopHook(settings)
  return Boolean(at) && !isCurrent(settings.hooks!.Stop![at![0]].hooks![at![1]])
}

/** Where our handler sits under Stop, as [group, handler] (the indices Codex keys its approval by), or null. */
export function findStopHook(settings: HookSettings): [number, number] | null {
  const groups = settings.hooks?.Stop ?? []
  for (let g = 0; g < groups.length; g++) {
    const h = (groups[g].hooks ?? []).findIndex(isOurs)
    if (h >= 0) return [g, h]
  }
  return null
}

/** Adds our handler as its own Stop group (or brings an old one up to date in place), leaving every other hook as it was. */
export function withStopHook(settings: HookSettings): HookSettings {
  const at = findStopHook(settings)
  const hooks = settings.hooks ?? {}
  if (at) {
    if (!stopHookOutdated(settings)) return settings
    // Same position: Codex keys its approval by it (the changed hook still needs approving again in /hooks).
    const Stop = hooks.Stop!.map((g, gi) => (gi !== at[0] ? g : { ...g, hooks: g.hooks!.map((h, hi) => (hi === at[1] ? OURS : h)) }))
    return { ...settings, hooks: { ...hooks, Stop } }
  }
  return { ...settings, hooks: { ...hooks, Stop: [...(hooks.Stop ?? []), { hooks: [OURS] }] } }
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
  if (state === 'outdated')
    return (
      `Narrator’s Stop hook is an older version that no longer keeps you working: the user presses Reconnect on ${harness === 'codex' ? 'Codex' : 'Claude Code'} ` +
      `in Narrator → Settings → Agents${harness === 'codex' ? ', then approves the hook again with /hooks in Codex' : ''}.`
    )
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
  let settings: HookSettings
  try {
    settings = read(file)
    at = findStopHook(settings)
  } catch {
    return 'off'
  }
  if (!at) return 'off'
  if (stopHookOutdated(settings)) return 'outdated'
  if (harness === 'claude-code') return 'on'
  try {
    return codexApproved(fs.readFileSync(path.join(codexHome(), 'config.toml'), 'utf8'), file, at) ? 'on' : 'needs-approval'
  } catch {
    return 'needs-approval'
  }
}

/**
 * Whether the stopping session owns any of this work: its transcript holds a run id, task id or request id it was
 * handed. Only transcripts under the harnesses' own folders are read (the path arrives as tool input).
 */
function readTranscript(transcriptPath: string | undefined): string | undefined {
  if (!transcriptPath || !path.isAbsolute(transcriptPath)) return undefined
  const file = path.resolve(transcriptPath)
  const roots = [path.join(os.homedir(), '.claude'), codexHome()].map((r) => path.resolve(r) + path.sep)
  if (!roots.some((root) => file.startsWith(root))) return undefined
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

export function transcriptOwns(transcriptPath: string | undefined, ids: string[]): boolean {
  const text = ids.length ? readTranscript(transcriptPath) : undefined
  return text !== undefined && ownsAny(text, ids)
}

/** The series (of `slugs`) whose job this transcript started or resumed. */
export function transcriptJobs(transcriptPath: string | undefined, slugs: string[]): string[] {
  const text = slugs.length ? readTranscript(transcriptPath) : undefined
  return text === undefined ? [] : slugs.filter((slug) => startedJob(text, slug))
}

/** A start_series_job / resume_series_job call for `slug` (Claude Code's JSON input, or Codex's escaped arguments string). */
export const startedJob = (transcript: string, slug: string): boolean =>
  new RegExp(`(start|resume)_series_job[\\s\\S]{0,400}?slug\\\\?"\\s*:\\s*\\\\?"${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\\\?"`).test(
    transcript,
  )

export const ownsAny = (transcript: string, ids: string[]): boolean => ids.some((id) => transcript.includes(id))

/** The calling harness's hook, for the tools that report it (get_app_status, start_chapter_run). */
export function stopHookFor(client: string): { state: StopHookState; advice: string | null } | undefined {
  const harness = HARNESSES.find((h) => h === client)
  if (!harness) return undefined
  const state = stopHookState(harness)
  return { state, advice: stopHookAdvice(harness, state) }
}

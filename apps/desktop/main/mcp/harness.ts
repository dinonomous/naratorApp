/** Every harness Connect can register with, and the ones that also support a Stop hook (stopHook.ts). */
export const SERVER_NAME = 'narrator'
/** The header Connect adds per harness: Codex sends no User-Agent at all, so that alone can't name it. */
export const CLIENT_HEADER = 'X-Narrator-Client'
export const HARNESSES = ['claude-code', 'codex', 'opencode'] as const
export type Harness = (typeof HARNESSES)[number]

// shortcut: OpenCode v2.5.1 has no turn-end block hook, so an OpenCode run can be left waiting mid-run; add an OpenCode plugin hook once its API can block stop.
export const STOP_HOOK_HARNESSES = ['claude-code', 'codex'] as const
export type StopHookHarness = (typeof STOP_HOOK_HARNESSES)[number]

export const supportsStopHook = (harness: Harness): harness is StopHookHarness =>
  (STOP_HOOK_HARNESSES as readonly string[]).includes(harness)

export type HarnessRun = (bin: string, args: string[]) => Promise<string>

/** One harness's CLI quirks: how it is detected, registered, removed, and its command preview. */
export interface HarnessDriver {
  bin: string
  command(url: string): string
  connected(bin: string, run: HarnessRun): Promise<boolean>
  connect(bin: string, run: HarnessRun, opts: { url: string; token: string; allowTools?: boolean }): Promise<void>
  disconnect(bin: string, run: HarnessRun): Promise<void>
}

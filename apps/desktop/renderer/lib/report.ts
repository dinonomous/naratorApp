import { toast } from 'sonner'
import { getTrpc } from './trpc'

/**
 * How the page reports what went wrong. A packaged build has no DevTools console, so a bare
 * `console.error` or an empty `catch` means neither the user nor the beta log ever hears of it.
 *
 * The rule: a failure of something the user asked for, or that leaves the screen showing stale or
 * missing data, is `reportError` (logged AND toasted). A failure of something the user never sees
 * (a cover thumbnail, a cache prefetch, a status poll) is `reportError(..., { toast: false })`:
 * logged, not shown. Nothing is dropped without at least the log line. Cleanup that is allowed to
 * fail (`rm` of a temp file) is the one case that stays an empty catch, and only in main.
 */

let sinking = false

/** Fire-and-forget into main.log. Never throws and never recurses if the log call itself fails. */
export function logToMain(level: 'error' | 'warn' | 'info', message: string): void {
  if (sinking) return
  sinking = true
  try {
    getTrpc()
      .system.log.mutate({ level, message: message.slice(0, 4000) })
      .catch(() => {})
  } catch {
    // The preload is absent (SSR, a test page): there is nowhere to log to.
  } finally {
    sinking = false
  }
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The tRPC error code (`NOT_FOUND`, `CONFLICT`, ...) when `err` came from main. */
export function errorCode(err: unknown): string | undefined {
  return (err as { data?: { code?: string } } | null)?.data?.code
}

/** A Stop is not a failure: main's CancelledError reaches here as the message 'cancelled'. */
function isBenign(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name
  return errorMessage(err) === 'cancelled' || name === 'AbortError'
}

export function reportError(where: string, err: unknown, opts: { toast?: boolean } = {}): void {
  if (isBenign(err)) return
  const message = errorMessage(err)
  const stack = err instanceof Error && err.stack ? `\n${err.stack.split('\n').slice(1, 6).join('\n')}` : ''
  logToMain('error', `${where}: ${message}${stack}`)
  // `id` makes sonner update one toast instead of stacking the same failure.
  if (opts.toast !== false) toast.error(where, { id: `${where}:${message}`, description: message })
}

/** Mirrors every toast into the log, so the file shows what the user was told. Call once, from _app. */
let toastLogged = false
function installToastLogging(): void {
  if (toastLogged) return // StrictMode and hot reload run the install effect again
  toastLogged = true
  const levels = { error: 'error', warning: 'warn', success: 'info', info: 'info' } as const
  for (const kind of Object.keys(levels) as (keyof typeof levels)[]) {
    const original = toast[kind]
    toast[kind] = ((message: unknown, data?: { description?: unknown }) => {
      const text = typeof message === 'string' ? message : '(rich toast)'
      const detail = typeof data?.description === 'string' ? ` - ${data.description}` : ''
      logToMain(levels[kind], `[toast ${kind}] ${text}${detail}`)
      return (original as (m: unknown, d?: unknown) => string | number)(message, data)
    }) as typeof original
  }
}

/** Unhandled errors and rejections: the safety net under every handler that forgot to report. Returns cleanup. */
export function installGlobalReporting(): () => void {
  installToastLogging()
  const onError = (e: ErrorEvent) => {
    // The browser's own harmless layout notice, not a fault.
    if (e.message.includes('ResizeObserver loop')) return
    reportError('Something went wrong', e.error ?? e.message)
  }
  const onRejection = (e: PromiseRejectionEvent) => reportError('Something went wrong', e.reason)
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  return () => {
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
  }
}

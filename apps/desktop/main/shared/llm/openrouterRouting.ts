import { config } from '~/core/config'
import log from '~/core/logger'

/**
 * Picks which OpenRouter hosts a structured-output call may land on.
 *
 * OpenRouter fans one model id across many independent hosts and load-balances
 * between them, and they do NOT share capabilities: `minimax/minimax-m3` is
 * served by 13 hosts of which only 5 implement `structured_outputs`. Every
 * request was therefore a coin flip — three consecutive `[]` replies on one
 * batch, then the identical request succeeding on retry because the router
 * happened to pick a different host.
 *
 * `provider.require_parameters` does NOT fix this: it matches on the parameter
 * NAME sent (`response_format`), and the broken hosts do advertise that — they
 * accept the field and ignore the schema inside it. `structured_outputs` is the
 * stricter flag that actually means "enforced", so routing is pinned to those
 * hosts via `provider.only`.
 *
 * Read from OpenRouter's catalogue rather than hardcoded, because hosts are
 * added and removed continuously.
 */

/**
 * model -> in-flight-or-resolved lookup. Caching the PROMISE is the cache and
 * the concurrent-call dedupe in one: two stages starting at once share the
 * single request. Process-lifetime, so it costs one GET per model per launch —
 * persisting it across restarts would be more moving parts than it saves.
 */
const lookups = new Map<string, Promise<string[] | null>>()

async function fetchProviders(model: string): Promise<string[] | null> {
  const response = await fetch(`${config.openrouterBaseUrl.replace(/\/$/, '')}/models/${model}/endpoints`, {
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)

  const endpoints =
    ((await response.json()) as { data?: { endpoints?: Array<{ tag?: string; supported_parameters?: string[] }> } }).data?.endpoints ?? []

  // `tag` is "<provider-slug>/<quantization>" (e.g. "coreweave/fp4"); the slug
  // before the slash is what `provider.only` expects.
  //
  // The deny list is applied here rather than via `provider.ignore` so the
  // logged list is the list actually used — a host filtered out server-side
  // would still appear here and make the log lie about where calls can land.
  const denied = new Set(config.openrouterDenyProviders)
  const providers = [
    ...new Set(
      endpoints
        .filter((e) => e.supported_parameters?.includes('structured_outputs'))
        .map((e) => (e.tag ?? '').split('/')[0])
        .filter((slug) => slug && !denied.has(slug)),
    ),
  ]
  // No qualifying host means `only: []`, which is a hard routing failure —
  // prefer unpinned routing plus the schema-in-prompt fallback over no route.
  if (providers.length === 0) return null

  log.info(
    `[llm-routing] ${model}: ${providers.length}/${endpoints.length} host(s) enforce ` + `structured_outputs (${providers.join(', ')})`,
  )
  return providers
}

/**
 * Hosts for `model` that actually enforce a JSON schema, or null to leave
 * routing unrestricted. Never throws — a routing hint must not be able to break
 * generation; on failure the caller keeps unpinned routing and the
 * schema-in-prompt fallback.
 */
export function structuredOutputProviders(model: string): Promise<string[] | null> {
  let lookup = lookups.get(model)
  if (!lookup) {
    lookup = fetchProviders(model).catch((err) => {
      log.warn(`[llm-routing] could not read endpoints for ${model}, leaving routing unpinned:`, err)
      lookups.delete(model) // a transient failure shouldn't poison the rest of the run
      return null
    })
    lookups.set(model, lookup)
  }
  return lookup
}

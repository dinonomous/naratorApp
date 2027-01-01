import { ConnectorError, type ConnectorAdapter, type ConnectorSpec, type ConnectionStatus } from './types'

export interface ConnectionRecord {
  id: number
  connectorId: string
  status: ConnectionStatus
}

export interface PublicationRecord {
  id: number
  status: 'running' | 'done' | 'failed'
  result: string | null
}

export interface PublicationPatch {
  status?: 'running' | 'done' | 'failed'
  result?: string | null
  remoteId?: string | null
  remoteUrl?: string | null
  progress?: number | null
  error?: string | null
  errorKind?: string | null
}

export interface PublicationStore {
  findByKey(key: string): PublicationRecord | undefined
  insert(row: { connectionId: number; capability: string; idempotencyKey: string; input: string }): number
  update(id: number, patch: PublicationPatch): void
}

export interface RunDeps {
  specs: Record<string, ConnectorSpec>
  adapters: Record<string, ConnectorAdapter>
  store: PublicationStore
  getConnection(id: number): ConnectionRecord | undefined
  getAppCredentials(connectorId: string): Record<string, string> | null
  accessToken(connectorId: string, connectionId: number, spec: ConnectorSpec, force: boolean): Promise<string>
  markNeedsReauth(connectionId: number): void
  fetch: typeof fetch
  newIdempotencyKey(): string
}

export interface RunRequest {
  connectionId: number
  capability: string
  input: unknown
  idempotencyKey?: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
}

function remoteFields(output: unknown): { remoteId?: string; remoteUrl?: string } {
  if (!output || typeof output !== 'object') return {}
  const o = output as Record<string, unknown>
  return {
    remoteId: typeof o.remoteId === 'string' ? o.remoteId : undefined,
    remoteUrl: typeof o.url === 'string' ? o.url : undefined,
  }
}

function outputProblem(spec: ConnectorSpec, capability: string, err: unknown): ConnectorError {
  const detail = err instanceof Error ? err.message : String(err)
  return new ConnectorError('network', `${spec.label} returned an unexpected ${capability} response: ${detail}`)
}

/**
 * The one execution path for every connector capability (plan 38): validate ->
 * ledger/idempotency -> token -> adapter (refresh once on 401) -> ledger.
 * Pure: the DB, vault and adapters are injected, so tools/checks runs this with
 * a fake connector under plain node.
 */
export async function runCapability(deps: RunDeps, req: RunRequest): Promise<unknown> {
  const connection = deps.getConnection(req.connectionId)
  if (!connection) throw new ConnectorError('rejected', `No connection ${req.connectionId}.`)
  if (connection.status === 'needs_reauth') throw new ConnectorError('reauth', 'This connection needs to be reconnected.')

  const spec = deps.specs[connection.connectorId]
  const adapter = deps.adapters[connection.connectorId]
  if (!spec || !adapter) throw new ConnectorError('unsupported', `Unknown connector: ${connection.connectorId}`)
  const cap = spec.capabilities[req.capability]
  if (!cap) throw new ConnectorError('unsupported', `${spec.label} does not support ${req.capability}.`)

  const parsed = cap.input.safeParse(req.input)
  if (!parsed.success) {
    throw new ConnectorError(
      'bad_request',
      `Invalid ${req.capability} input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`,
    )
  }

  // Scope caller keys by connection+capability so the same key on two connections cannot replay each other's result.
  const key = req.idempotencyKey ? `${connection.id}:${req.capability}:${req.idempotencyKey}` : deps.newIdempotencyKey()
  let pubId: number | undefined
  if (cap.kind === 'write') {
    const existing = deps.store.findByKey(key)
    if (existing) {
      if (existing.status === 'done' && existing.result) return JSON.parse(existing.result)
      if (existing.status === 'running') {
        throw new ConnectorError('rejected', 'An invocation with this idempotency key is already running.')
      }
      pubId = existing.id
      deps.store.update(pubId, { status: 'running', result: null, error: null, errorKind: null, progress: 0 })
    } else {
      pubId = deps.store.insert({
        connectionId: connection.id,
        capability: req.capability,
        idempotencyKey: key,
        input: JSON.stringify(parsed.data),
      })
    }
  }

  const progress = (percent: number) => {
    if (pubId !== undefined) deps.store.update(pubId, { progress: percent })
    req.onProgress?.(percent)
  }

  try {
    const attempt = async (force: boolean) => {
      const token = await deps.accessToken(connection.connectorId, connection.id, spec, force)
      return adapter.invoke({
        capability: req.capability,
        input: parsed.data,
        accessToken: token,
        appCredentials: deps.getAppCredentials(connection.connectorId) ?? {},
        fetch: deps.fetch,
        onProgress: progress,
        signal: req.signal,
      })
    }

    let raw: unknown
    try {
      raw = await attempt(false)
    } catch (err) {
      if (err instanceof ConnectorError && err.kind === 'unauthorized') {
        raw = await attempt(true)
      } else {
        throw err
      }
    }

    const out = cap.output.safeParse(raw)
    if (!out.success) throw outputProblem(spec, req.capability, out.error)

    if (pubId !== undefined) {
      const { remoteId, remoteUrl } = remoteFields(out.data)
      deps.store.update(pubId, {
        status: 'done',
        result: JSON.stringify(out.data),
        remoteId,
        remoteUrl,
        progress: 100,
        error: null,
        errorKind: null,
      })
    }
    return out.data
  } catch (err) {
    const ce =
      err instanceof ConnectorError
        ? err.kind === 'unauthorized'
          ? new ConnectorError('reauth', err.message)
          : err
        : new ConnectorError('network', err instanceof Error ? err.message : String(err))
    if (pubId !== undefined) deps.store.update(pubId, { status: 'failed', error: ce.message, errorKind: ce.kind })
    if (ce.kind === 'reauth') deps.markNeedsReauth(connection.id)
    throw ce
  }
}

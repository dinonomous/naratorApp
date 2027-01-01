import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import log from '~/core/logger'
import * as connRepo from '~/shared/db/repository/connectors'
import { getStorageRoot } from '~/shared/storage/paths'
import { CONNECTOR_SPECS } from './specs'
import { CONNECTOR_ADAPTERS } from './adapters'
import { runCapability, type RunDeps, type RunRequest } from './invoke'
import { TokenManager } from './tokens'
import { ConnectorError, type ConnectorSpec } from './types'
import * as vault from './vault'

export const connectorFetch: typeof fetch = (input, init) => fetch(input, init)

const changeEvents = new EventEmitter()
changeEvents.setMaxListeners(50)

/** Connection state changed (connect/disconnect/reauth/credential edit) — for live sidebar/page badges. */
export function onConnectorsChanged(listener: () => void): () => void {
  changeEvents.on('change', listener)
  return () => changeEvents.off('change', listener)
}

export function notifyConnectorsChanged(): void {
  changeEvents.emit('change')
}

export function hasActiveConnection(connectorId?: string): boolean {
  return connRepo.listConnections().some((c) => c.status === 'active' && (!connectorId || c.connectorId === connectorId))
}

export const tokenManager = new TokenManager({
  load: vault.loadCredential,
  save: vault.saveCredential,
  appCredentials: vault.getAppCredentials,
  fetch: connectorFetch,
  now: Date.now,
})

const deps: RunDeps = {
  specs: CONNECTOR_SPECS as Record<string, ConnectorSpec>,
  adapters: CONNECTOR_ADAPTERS,
  store: {
    findByKey: (key) => connRepo.findPublicationByKey(key),
    insert: (row) => connRepo.insertPublication(row),
    update: (id, patch) => connRepo.updatePublication(id, patch),
  },
  getConnection: (id) => {
    const c = connRepo.getConnection(id)
    return c ? { id: c.id, connectorId: c.connectorId, status: c.status } : undefined
  },
  getAppCredentials: vault.getAppCredentials,
  accessToken: async (connectorId, connectionId, spec, force) => {
    if (spec.auth.kind !== 'oauth-loopback') throw new ConnectorError('unsupported', 'Only OAuth connections are supported so far.')
    return tokenManager.accessToken(connectionId, connectorId, spec.auth, force)
  },
  markNeedsReauth: (id) => {
    connRepo.updateConnection(id, { status: 'needs_reauth' })
    notifyConnectorsChanged()
  },
  fetch: connectorFetch,
  newIdempotencyKey: () => randomUUID(),
}

/**
 * Uploads may only read files the app itself stores (rendered videos/assets),
 * never an arbitrary local path an agent or renderer supplies. realpath
 * resolves symlinks so a link inside storage cannot point outside it.
 */
function guardStoredVideoPath(input: unknown): void {
  if (!input || typeof input !== 'object') return
  const raw = (input as { videoPath?: unknown }).videoPath
  if (typeof raw !== 'string' || !raw) return
  let real: string
  let root: string
  try {
    real = fs.realpathSync(raw)
    root = fs.realpathSync(getStorageRoot())
  } catch {
    throw new ConnectorError('bad_request', 'videoPath must be an existing file inside the app storage folder.')
  }
  if (real !== root && !real.startsWith(root + path.sep)) {
    throw new ConnectorError('bad_request', 'videoPath must be a file inside the app storage folder.')
  }
}

export function invokeCapability(req: RunRequest): Promise<unknown> {
  try {
    guardStoredVideoPath(req.input)
  } catch (err) {
    return Promise.reject(err)
  }
  return runCapability(deps, req)
}

/** App credentials changed/removed: drop cached access tokens and require reconnecting existing accounts. */
export function invalidateConnectorSession(connectorId: string): void {
  for (const c of connRepo.listConnections()) {
    if (c.connectorId !== connectorId) continue
    tokenManager.forget(c.id)
    if (c.status !== 'needs_reauth') connRepo.updateConnection(c.id, { status: 'needs_reauth' })
  }
  notifyConnectorsChanged()
}

export function forgetConnection(connectionId: number): void {
  tokenManager.forget(connectionId)
}

export async function revokeConnection(connectionId: number): Promise<void> {
  const c = connRepo.getConnection(connectionId)
  const cred = vault.loadCredential(connectionId)
  const spec = c ? (CONNECTOR_SPECS as Record<string, ConnectorSpec>)[c.connectorId] : undefined
  if (!c || !cred || !spec || spec.auth.kind !== 'oauth-loopback') return
  try {
    await tokenManager.revoke(c.connectorId, spec.auth, cred)
  } catch (err) {
    log.warn(`[connectors] revoke failed for connection ${connectionId}:`, err)
  }
}

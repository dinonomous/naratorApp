import { BrowserWindow, shell } from 'electron'
import { WEB_URL } from '~/core/config'
import log from '~/core/logger'
import * as connRepo from '~/shared/db/repository/connectors'
import { CONNECTOR_SPECS } from './specs'
import { CONNECTOR_ADAPTERS } from './adapters'
import { connectorFetch, notifyConnectorsChanged, tokenManager } from './service'
import { runLoopbackAuth } from './loopback'
import * as vault from './vault'
import { ConnectorError, type ConnectorSpec } from './types'

/**
 * Non-blocking connect flow for the walkthrough: `startConnectFlow` returns
 * the authorize URL immediately (so the UI can show Copy link / Open in
 * browser while the browser is doing its thing), and completes in the
 * background. The renderer polls `authStatus`.
 */
export type AuthStatus =
  | { status: 'idle' }
  | { status: 'pending'; authUrl: string }
  | { status: 'done'; connectionId: number }
  | { status: 'error'; error: string }

interface Pending {
  status: 'pending' | 'done' | 'error'
  authUrl: string
  error?: string
  connectionId?: number
  controller: AbortController
}

const pending = new Map<string, Pending>()

const specOf = (id: string): ConnectorSpec => (CONNECTOR_SPECS as Record<string, ConnectorSpec>)[id]

export function getAuthStatus(connectorId: string): AuthStatus {
  const p = pending.get(connectorId)
  if (!p) return { status: 'idle' }
  if (p.status === 'pending') return { status: 'pending', authUrl: p.authUrl }
  if (p.status === 'done') return { status: 'done', connectionId: p.connectionId! }
  return { status: 'error', error: p.error ?? 'Authorization failed.' }
}

export function cancelConnectFlow(connectorId: string): void {
  const p = pending.get(connectorId)
  if (!p) return
  p.controller.abort()
  pending.delete(connectorId)
}

export function openAuthUrl(connectorId: string): void {
  const url = pending.get(connectorId)?.authUrl
  if (url) void shell.openExternal(url).catch((err) => log.warn('[connectors] could not open browser:', err))
}

export async function startConnectFlow(connectorId: string): Promise<{ authUrl: string }> {
  const spec = specOf(connectorId)
  if (!spec) throw new ConnectorError('unsupported', `Unknown connector: ${connectorId}`)
  if (spec.auth.kind !== 'oauth-loopback') {
    throw new ConnectorError('unsupported', `${spec.label} uses a manual token, which is not wired yet.`)
  }
  const auth = spec.auth
  const adapter = CONNECTOR_ADAPTERS[connectorId]
  if (!adapter) throw new ConnectorError('unsupported', `${spec.label} has no adapter.`)
  const app = vault.getAppCredentials(connectorId) ?? {}
  if (!app.clientId) throw new ConnectorError('bad_request', `Save your ${spec.label} app credentials first.`)

  const previous = pending.get(connectorId)
  if (previous) previous.controller.abort()

  const controller = new AbortController()
  const entry: Pending = { status: 'pending', authUrl: '', controller }
  pending.set(connectorId, entry)

  let resolveUrl!: (url: string) => void
  const urlReady = new Promise<string>((resolve) => {
    resolveUrl = resolve
  })

  void (async () => {
    try {
      const grant = await runLoopbackAuth({
        auth,
        clientId: app.clientId,
        clientSecret: app.clientSecret || undefined,
        fetch: connectorFetch,
        onAuthUrl: (url) => {
          entry.authUrl = url
          resolveUrl(url)
          void shell.openExternal(url).catch((err) => log.warn('[connectors] could not open browser:', err))
        },
        redirectUrl: `${WEB_URL}/desktop/signed-in`,
        signal: controller.signal,
        timeoutMs: 60_000, // never left listening in the background after the user gives up
        open: () => {},
      })

      const info = (await adapter.invoke({
        capability: 'validateConnection',
        input: {},
        accessToken: grant.accessToken,
        appCredentials: app,
        fetch: connectorFetch,
      })) as { remoteId: string; accountLabel: string; avatarUrl?: string; longUploads?: string }

      const existing = connRepo.listConnections().find((c) => c.connectorId === spec.id && c.remoteId === info.remoteId)
      const meta = JSON.stringify({ avatarUrl: info.avatarUrl, longUploads: info.longUploads })
      const connection = existing
        ? connRepo.updateConnection(existing.id, { label: info.accountLabel, status: 'active', meta })!
        : connRepo.insertConnection({ connectorId: spec.id, remoteId: info.remoteId, label: info.accountLabel, meta })
      vault.saveCredential(connection.id, grant.credential)
      tokenManager.seed(connection.id, grant.accessToken, grant.expiresAt)
      notifyConnectorsChanged()
      entry.status = 'done'
      entry.connectionId = connection.id
      BrowserWindow.getAllWindows()[0]?.focus()
    } catch (err) {
      entry.status = 'error'
      entry.error = err instanceof Error ? err.message : String(err)
      resolveUrl(entry.authUrl)
    }
  })()

  const authUrl = await urlReady
  const latest = pending.get(connectorId)
  if (!authUrl || latest !== entry) {
    throw new ConnectorError('bad_request', entry.error ?? 'Could not start the browser authorization.')
  }
  return { authUrl }
}

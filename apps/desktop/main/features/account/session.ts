import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { app, powerMonitor } from 'electron'
import * as settingsRepo from '~/shared/db/repository/appSettings'
import { openSecret, sealSecret, type StoredSecret } from '~/shared/settings/secrets'
import { API_URL, AUTH_REQUIRED, OAUTH_CLIENT_ID, WEB_URL } from '~/core/config'
import log from '~/core/logger'
import * as oauth from './oauth'
import { createOfflineRetrier, refreshWithRetry, sessionAllows } from './refresh'

/**
 * The Electron side of the login: account state, the sealed refresh token,
 * single-flight access-token refresh, and device registration. `session.ts`
 * (not `oauth.ts`) owns everything that touches `app_settings` or electron.
 */

/** `checking`: launched with a stored token that has not been verified yet. Not `signed_out`, or the sign-in screen flashes for everyone already signed in. */
export type AccountState = 'checking' | 'signed_out' | 'signing_in' | 'signed_in' | 'offline' | 'device_limit' | 'not_invited'

export interface DeviceInfo {
  id: string
  name: string
  platform: string
  arch: string
  appVersion: string
  firstSeen?: string
  lastSeen?: string
}

export interface AccountStatus {
  state: AccountState
  email: string | null
  name: string | null
  image: string | null
  plan: string | null
  deviceId: string
  /** Populated only in `device_limit`, so the renderer can offer Remove. */
  devices: DeviceInfo[]
  /** Human message for the offline/failed-login screens. */
  error: string | null
  authRequired: boolean
  /** null when signed out (nothing stored); Settings' unencrypted-storage warning reads this. */
  refreshTokenEncrypted: boolean | null
}

const REFRESH_TOKEN_KEY = 'account.refreshToken'
const DEVICE_ID_KEY = 'account.deviceId'
const REFRESH_MARGIN_MS = 2 * 60 * 1000
// A blackholed network must end in the offline screen, not an endless "checking".
const REQUEST_TIMEOUT_MS = 15_000

const bus = new EventEmitter()
// A refresh that timed out under a busy loop leaves `offline`; nobody should have to click to leave it.
const offlineRetrier = createOfflineRetrier({ attempt: () => retry(), isOffline: () => current.state === 'offline' })
let resumeHooked = false

let deviceId: string | null = null
let accessToken: string | null = null
let accessTokenExpiresAt = 0
let refreshing: Promise<string> | null = null
let loginController: AbortController | null = null
// The authorize URL of the sign-in in flight, so a closed browser tab can be reopened.
let loginUrl: string | null = null
let verifiedThisLaunch = false

let current: Omit<AccountStatus, 'deviceId' | 'refreshTokenEncrypted'> = {
  state: AUTH_REQUIRED ? 'checking' : 'signed_out',
  email: null,
  name: null,
  image: null,
  plan: null,
  devices: [],
  error: null,
  authRequired: AUTH_REQUIRED,
}

function ensureDeviceId(): string {
  if (deviceId) return deviceId
  const existing = settingsRepo.getSetting(DEVICE_ID_KEY)
  deviceId = existing ?? randomUUID()
  if (!existing) settingsRepo.setSetting(DEVICE_ID_KEY, deviceId)
  return deviceId
}

function readStoredRefreshSecret(): StoredSecret | null {
  const raw = settingsRepo.getSetting(REFRESH_TOKEN_KEY)
  return raw ? (JSON.parse(raw) as StoredSecret) : null
}

function readRefreshToken(): string | null {
  const stored = readStoredRefreshSecret()
  if (!stored) return null
  try {
    return openSecret(stored)
  } catch {
    // Sealed under a keyring this session can't open — treat as absent, not a crash loop.
    return null
  }
}

function storeRefreshToken(token: string): void {
  settingsRepo.setSetting(REFRESH_TOKEN_KEY, JSON.stringify(sealSecret(token)))
}

function clearStoredRefreshToken(): void {
  settingsRepo.deleteSetting(REFRESH_TOKEN_KEY)
}

function setState(patch: Partial<typeof current>): void {
  const before = current.state
  current = { ...current, ...patch }
  offlineRetrier.onState(current.state)
  // The state name and the error, never the email or any token.
  if (current.state !== before || patch.error) log.info(`[account] ${before} -> ${current.state}${patch.error ? `: ${patch.error}` : ''}`)
  bus.emit('change', getStatus())
}

export function getStatus(): AccountStatus {
  const stored = readStoredRefreshSecret()
  return { ...current, deviceId: ensureDeviceId(), refreshTokenEncrypted: stored ? stored.encrypted : null }
}

/** Subscribes to status changes; returns an unsubscribe function. Fed to `account.events`. */
export function onAccountChange(listener: (status: AccountStatus) => void): () => void {
  bus.on('change', listener)
  return () => bus.off('change', listener)
}

async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getAccessToken()
  return fetch(`${API_URL}${path}`, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}`, 'x-device-id': ensureDeviceId() },
  })
}

/** True (and signs out) when a response's body is the device-revoked error the API middleware returns on 403. */
async function checkDeviceRevoked(res: Response): Promise<boolean> {
  if (res.status !== 403) return false
  const body = await res
    .clone()
    .json()
    .catch(() => null)
  if ((body as { error?: string } | null)?.error !== 'device_revoked') return false
  await signOutLocally()
  return true
}

async function registerDeviceAndLoadMe(): Promise<void> {
  const id = ensureDeviceId()
  const devRes = await authedFetch('/v1/devices', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id,
      name: os.hostname(),
      platform: process.platform,
      arch: process.arch,
      appVersion: app.getVersion(),
    }),
  })
  if (devRes.status === 409) {
    const body = (await devRes.json()) as { devices: DeviceInfo[] }
    setState({ state: 'device_limit', devices: body.devices, error: null })
    return
  }
  // Closed beta: the API refuses devices for accounts without the beta role.
  if (devRes.status === 403) {
    const body = (await devRes
      .clone()
      .json()
      .catch(() => null)) as { error?: string } | null
    if (body?.error === 'beta_invite_required') {
      const meRes = await authedFetch('/v1/me')
      const me = meRes.ok ? ((await meRes.json()) as { email: string; name: string | null }) : null
      setState({ state: 'not_invited', email: me?.email ?? null, name: me?.name ?? null, devices: [], error: null })
      return
    }
  }
  if (await checkDeviceRevoked(devRes)) return
  if (!devRes.ok) throw new Error(`POST /v1/devices failed: ${devRes.status}`)

  const meRes = await authedFetch('/v1/me')
  if (await checkDeviceRevoked(meRes)) return
  if (!meRes.ok) throw new Error(`GET /v1/me failed: ${meRes.status}`)
  const me = (await meRes.json()) as { email: string; name: string | null; image: string | null; plan: string }
  setState({ state: 'signed_in', email: me.email, name: me.name, image: me.image, plan: me.plan, devices: [], error: null })
}

async function performRefresh(): Promise<string> {
  const stored = readRefreshToken()
  if (!stored) {
    setState({ state: 'signed_out' })
    throw new oauth.OAuthError('invalid_grant', 'Not signed in')
  }
  try {
    // refreshWithRetry stores the rotated refresh token BEFORE resolving, so a crash between
    // "server rotated it" and "we saved it" can't strand the app on a token
    // the server has already revoked as reused.
    const tokens = await refreshWithRetry(stored, {
      readToken: readRefreshToken,
      storeToken: storeRefreshToken,
      refresh: (refreshToken) => oauth.refreshTokens({ apiUrl: API_URL, clientId: OAUTH_CLIENT_ID, refreshToken }),
    })
    accessToken = tokens.access_token
    accessTokenExpiresAt = Date.now() + tokens.expires_in * 1000
    verifiedThisLaunch = true
    // A background refresh that failed on a blip left us `offline`; this success ends it.
    if (current.state === 'offline') setState({ state: 'signed_in', error: null })
    return accessToken
  } catch (err) {
    if (err instanceof oauth.OAuthError && err.code === 'invalid_grant') {
      clearStoredRefreshToken()
      setState({ state: 'signed_out', error: null })
    } else {
      setState({ state: 'offline', error: err instanceof Error ? err.message : String(err) })
    }
    throw err
  }
}

function doRefresh(): Promise<string> {
  if (!refreshing) refreshing = performRefresh().finally(() => (refreshing = null))
  return refreshing
}

/** Single-flight: every concurrent caller shares one in-flight refresh. Refreshes when <2min remain. */
export async function getAccessToken(): Promise<string> {
  if (accessToken && Date.now() < accessTokenExpiresAt - REFRESH_MARGIN_MS) return accessToken
  return doRefresh()
}

/** Forces one refresh regardless of expiry — used by `api.ts` after a 401. */
export function forceRefresh(): Promise<string> {
  accessTokenExpiresAt = 0
  return doRefresh()
}

/** Start gate for pipeline runs: throws unless signed in, or offline after a verified sign-in this launch (when auth is required). */
export function requireSignedIn(): void {
  if (!sessionAllows(AUTH_REQUIRED, current.state, verifiedThisLaunch)) throw new Error('Sign in to Narator first.')
}

/**
 * Gate on every paid API key read (via setAccountGate). Looser than the start gate:
 * a blip that drops a verified session to `offline` must not kill a running stage,
 * but offline-since-launch (never verified) still blocks. No offline grace.
 */
export function requireAccountForPaidCall(): void {
  if (sessionAllows(AUTH_REQUIRED, current.state, verifiedThisLaunch)) return
  throw new Error('Sign in to Narator first.')
}

export function getDeviceId(): string {
  return ensureDeviceId()
}

export async function signOutLocally(): Promise<void> {
  clearStoredRefreshToken()
  accessToken = null
  accessTokenExpiresAt = 0
  setState({ state: 'signed_out', email: null, name: null, image: null, plan: null, devices: [], error: null })
}

/** Restores the session at startup: refresh if a token is stored, `offline`/`signed_out` otherwise. Never throws. */
export async function restoreSession(): Promise<void> {
  ensureDeviceId()
  if (!resumeHooked) {
    resumeHooked = true
    powerMonitor.on('resume', () => offlineRetrier.nudge())
  }
  if (!readRefreshToken()) {
    setState({ state: 'signed_out' })
    return
  }
  try {
    await getAccessToken()
    await registerDeviceAndLoadMe()
  } catch (err) {
    // performRefresh/registerDeviceAndLoadMe already set the right state (offline/signed_out) in most
    // paths; whatever they missed must not leave the app on the loading screen.
    if (current.state === 'checking') setState({ state: 'offline', error: err instanceof Error ? err.message : String(err) })
  }
}

export async function retry(): Promise<void> {
  if (current.state === 'offline') return restoreSession()
  if (current.state !== 'not_invited') return
  // The role rides in the access token, so a fresh invite needs a fresh token.
  await forceRefresh()
  await registerDeviceAndLoadMe()
}

export async function login(open: (url: string) => void | Promise<void>): Promise<void> {
  if (current.state === 'signing_in') return
  loginController = new AbortController()
  setState({ state: 'signing_in', error: null })
  try {
    const tokens = await oauth.startLoopbackLogin({
      apiUrl: API_URL,
      webUrl: WEB_URL,
      clientId: OAUTH_CLIENT_ID,
      open: (url) => {
        loginUrl = url
        return open(url)
      },
      signal: loginController.signal,
    })
    storeRefreshToken(tokens.refresh_token)
    accessToken = tokens.access_token
    accessTokenExpiresAt = Date.now() + tokens.expires_in * 1000
    verifiedThisLaunch = true
    await registerDeviceAndLoadMe()
  } catch (err) {
    setState({ state: 'signed_out', error: err instanceof Error ? err.message : String(err) })
  } finally {
    loginController = null
    loginUrl = null
  }
}

/** Opens the in-flight sign-in page again, for someone who closed the browser tab. */
export async function reopenLogin(open: (url: string) => void | Promise<void>): Promise<void> {
  if (loginUrl) await open(loginUrl)
}

export function cancelLogin(): void {
  loginController?.abort()
}

export async function logout(): Promise<void> {
  const stored = readRefreshToken()
  if (stored) await oauth.revokeToken({ apiUrl: API_URL, clientId: OAUTH_CLIENT_ID, refreshToken: stored })
  await signOutLocally()
}

export async function listDevices(): Promise<DeviceInfo[]> {
  const res = await authedFetch('/v1/devices')
  if (!res.ok) throw new Error(`GET /v1/devices failed: ${res.status}`)
  const body = (await res.json()) as { devices: DeviceInfo[] }
  return body.devices
}

export type RemoveDeviceResult = { ok: true } | { ok: false; retryAfter: string }

export async function removeDevice(id: string): Promise<RemoveDeviceResult> {
  const res = await authedFetch(`/v1/devices/${id}`, { method: 'DELETE' })
  if (res.status === 429) {
    const body = (await res.json()) as { retryAfter: string }
    return { ok: false, retryAfter: body.retryAfter }
  }
  if (!res.ok) throw new Error(`DELETE /v1/devices/${id} failed: ${res.status}`)

  if (id === ensureDeviceId()) {
    await signOutLocally()
  } else if (current.state === 'device_limit') {
    await registerDeviceAndLoadMe()
  }
  return { ok: true }
}

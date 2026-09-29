import { API_URL } from '~/core/config'
import { forceRefresh, getAccessToken, getDeviceId, signOutLocally } from './session'

/**
 * `fetch` for `/v1/*`, for any future caller outside the account feature
 * (telemetry flush is the first one, stage 4). Adds the bearer token and
 * device id, retries once after a forced refresh on 401, and signs out
 * locally on a `device_revoked` 403 — the same rule `session.ts` applies to
 * its own device-registration call, kept here so callers don't re-derive it.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const deviceId = getDeviceId()
  const headers = (bearer: string): Record<string, string> => ({
    ...(init.headers as Record<string, string> | undefined),
    authorization: `Bearer ${bearer}`,
    'x-device-id': deviceId,
  })

  let token = await getAccessToken()
  let res = await fetch(`${API_URL}${path}`, { ...init, headers: headers(token) })

  if (res.status === 401) {
    token = await forceRefresh()
    res = await fetch(`${API_URL}${path}`, { ...init, headers: headers(token) })
  }

  if (res.status === 403) {
    const body = await res
      .clone()
      .json()
      .catch(() => null)
    if ((body as { error?: string } | null)?.error === 'device_revoked') await signOutLocally()
  }

  return res
}

export interface AllowanceMeter {
  status: string
  /** 0-100, whole number, as the API sends it. */
  percent: number
  resetsAt: string
}

export interface OpenCodeAllowance {
  rolling: AllowanceMeter
  weekly: AllowanceMeter
  monthly: AllowanceMeter
}

function meter(raw: unknown): AllowanceMeter | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Record<string, unknown>
  if (typeof m.status !== 'string' || typeof m.percent !== 'number' || typeof m.resetsAt !== 'string') return null
  return { status: m.status, percent: m.percent, resetsAt: m.resetsAt }
}

/** `GET /inference/go/v1/usage`: one meter per limit, all three required. Pure; pinned by a check. */
export function parseOpenCodeAllowance(body: unknown): OpenCodeAllowance | null {
  const usage = (body as { usage?: unknown } | null | undefined)?.usage
  if (!usage || typeof usage !== 'object') return null
  const u = usage as Record<string, unknown>
  const rolling = meter(u.rolling)
  const weekly = meter(u.weekly)
  const monthly = meter(u.monthly)
  return rolling && weekly && monthly ? { rolling, weekly, monthly } : null
}

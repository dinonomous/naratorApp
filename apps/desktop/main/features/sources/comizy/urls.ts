export const COMIZY_ORIGIN = 'https://comizy.io'

/** A predicate must also be safe for malformed manual input. */
export function isComizyUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      (url.hostname === 'comizy.io' || url.hostname === 'www.comizy.io') &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

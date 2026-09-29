/**
 * One shared "don't send before" time for every call on an LLMService. After a
 * 429, concurrent callers that each slept on their own would all wake at the
 * same instant and trip the limit again; sharing one cooldown makes them wait
 * out a single window instead. Import-free so tools/checks can pin it.
 */
export class Cooldown {
  private until = 0

  waitMs(now: number): number {
    return Math.max(0, this.until - now)
  }

  /** Extends the window; a shorter hint from a later 429 never cuts it short. */
  trip(now: number, ms: number): void {
    this.until = Math.max(this.until, now + ms)
  }
}

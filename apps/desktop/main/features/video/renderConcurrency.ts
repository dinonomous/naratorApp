/** Stop scheduling on failure, but finish active clips before their caller removes scratch files. */
export async function runWithConcurrencyLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0
  let failed = false
  let failure: unknown
  async function runner(): Promise<void> {
    while (!failed && next < items.length) {
      const i = next++
      try {
        await worker(items[i], i)
      } catch (err) {
        if (!failed) failure = err
        failed = true
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => runner()))
  if (failed) throw failure
}

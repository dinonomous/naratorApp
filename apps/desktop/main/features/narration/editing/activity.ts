/** Manual narration work must not race a pipeline run or another edit in the same series. */
const active = new Set<string>()
let pipelineGate: (seriesSlug: string) => void = () => {}

export function setNarrationEditGate(gate: typeof pipelineGate): void {
  pipelineGate = gate
}

export function isNarrationBusy(seriesSlug: string): boolean {
  return active.has(seriesSlug)
}

export function assertNarrationEditable(seriesSlug: string): void {
  if (active.has(seriesSlug)) throw new Error('A narration edit or memory rebuild is already running for this series.')
  pipelineGate(seriesSlug)
}

export async function withNarrationEdit<T>(seriesSlug: string, work: () => Promise<T>): Promise<T> {
  assertNarrationEditable(seriesSlug)
  active.add(seriesSlug)
  try {
    return await work()
  } finally {
    active.delete(seriesSlug)
  }
}

import type { VisionPanelFacts } from '../prompts/continuity'

/** Keep text-only facts with adjacent artwork; never discard a batch merely because it cannot supply a clip. */
export function narrationBatches(facts: VisionPanelFacts[], textOnly: Set<number>, size: number): VisionPanelFacts[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('Narration batch size must be a positive integer.')
  const batches: VisionPanelFacts[][] = []
  let pending: VisionPanelFacts[] = []
  for (const fact of facts.filter((f) => f.isMeaningful)) {
    pending.push(fact)
    if (pending.length >= size && pending.some((f) => !textOnly.has(f.panelId))) {
      batches.push(pending)
      pending = []
    }
  }
  if (pending.some((f) => !textOnly.has(f.panelId))) batches.push(pending)
  else if (pending.length && batches.length) batches[batches.length - 1].push(...pending)
  else if (pending.length) throw new Error('This chapter has story text but no artwork to narrate over.')
  return batches
}

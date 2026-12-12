/**
 * Plan 37 C3, the vision half of reconciling a name dispute: which of a chapter's batches must be asked again once a
 * face was retagged. Import-free (tools/checks/faceDisputes.check.ts).
 */

/** A batch is asked again when any panel it carries (its CONTEXT panel does not count: no entry comes back for it) was retagged. */
export function batchesToRedo<B extends { panels: { id: number }[] }>(batches: B[], retaggedPanelIds: ReadonlySet<number>): B[] {
  return batches.filter((b) => b.panels.some((p) => retaggedPanelIds.has(p.id)))
}

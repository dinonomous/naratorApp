import { eq, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { speakerLabels, type NewSpeakerLabel, type SpeakerLabel } from '../schema'

/** Hand-confirmed bubble -> speaker labels (see `speaker_labels` in the schema). A panel is saved as a whole. */

export function listByPanelIds(panelIds: number[]): Map<number, SpeakerLabel[]> {
  const byPanel = new Map<number, SpeakerLabel[]>()
  if (panelIds.length === 0) return byPanel
  for (const row of getDb().select().from(speakerLabels).where(inArray(speakerLabels.panelId, panelIds)).orderBy(speakerLabels.id).all()) {
    const rows = byPanel.get(row.panelId)
    if (rows) rows.push(row)
    else byPanel.set(row.panelId, [row])
  }
  return byPanel
}

/** Replaces the panel's labels. Atomic, so a failed save can't leave half a panel labelled. */
export function replaceForPanel(panelId: number, rows: Omit<NewSpeakerLabel, 'panelId'>[]): void {
  getDb().transaction((tx) => {
    tx.delete(speakerLabels).where(eq(speakerLabels.panelId, panelId)).run()
    if (rows.length > 0)
      tx.insert(speakerLabels)
        .values(rows.map((r) => ({ ...r, panelId })))
        .run()
  })
}

/** The crop moved (`panels.updateBbox`): the stored boxes describe pixels that are no longer there. */
export function clearForPanel(panelId: number): void {
  getDb().delete(speakerLabels).where(eq(speakerLabels.panelId, panelId)).run()
}

/** How many panels carry labels, across every series: the size of the training set so far. */
export function countLabelledPanels(): number {
  return (
    getDb()
      .select({ n: sql<number>`count(distinct ${speakerLabels.panelId})` })
      .from(speakerLabels)
      .get()?.n ?? 0
  )
}

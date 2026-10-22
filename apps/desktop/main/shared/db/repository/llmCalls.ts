import { and, asc, desc, eq, gt, isNull, sql, type SQL } from 'drizzle-orm'
import { getDb } from '../connection'
import { llmCalls, type LlmCall, type NewLlmCall } from '../schema'

/** Returns the row id: a trace line (shared/llm/callTrace.ts) carries it so the two can be joined. */
export function insertLlmCall(values: NewLlmCall): number {
  return getDb().insert(llmCalls).values(values).returning({ id: llmCalls.id }).get().id
}

/** Rows newer than the telemetry watermark, oldest first — see features/account/telemetry.ts. */
export function listLlmCallsAfter(id: number, limit: number): LlmCall[] {
  return getDb().select().from(llmCalls).where(gt(llmCalls.id, id)).orderBy(asc(llmCalls.id)).limit(limit).all()
}

/** The current watermark ceiling: what "everything so far" means when telemetry is re-enabled. */
export function maxLlmCallId(): number {
  return getDb()
    .select({ max: sql<number>`coalesce(max(${llmCalls.id}), 0)` })
    .from(llmCalls)
    .get()!.max
}

/** `created_at` is SQLite's UTC `current_timestamp` text, so compare it to SQLite's own clock. */
function since(days?: number): SQL | undefined {
  return days ? sql`${llmCalls.createdAt} >= datetime('now', ${`-${days} days`})` : undefined
}

const sums = {
  calls: sql<number>`count(*)`,
  failed: sql<number>`coalesce(sum(case when ${llmCalls.ok} then 0 else 1 end), 0)`,
  inputTokens: sql<number>`coalesce(sum(${llmCalls.inputTokens}), 0)`,
  outputTokens: sql<number>`coalesce(sum(${llmCalls.outputTokens}), 0)`,
  cachedTokens: sql<number>`coalesce(sum(${llmCalls.cachedTokens}), 0)`,
  totalTokens: sql<number>`coalesce(sum(${llmCalls.totalTokens}), 0)`,
  /** Null when no call in the group reported a cost — "unknown", not $0. */
  costUsd: sql<number | null>`sum(${llmCalls.costUsd})`,
}

export function usageSummary(days?: number) {
  const db = getDb()
  const where = since(days)
  return {
    totals: db.select(sums).from(llmCalls).where(where).get()!,
    byModel: db
      .select({ provider: llmCalls.provider, model: llmCalls.model, ...sums })
      .from(llmCalls)
      .where(where)
      .groupBy(llmCalls.provider, llmCalls.model)
      .orderBy(desc(sums.totalTokens))
      .all(),
    byTask: db
      .select({ label: llmCalls.label, ...sums })
      .from(llmCalls)
      .where(where)
      .groupBy(llmCalls.label)
      .orderBy(desc(sums.totalTokens))
      .all(),
    byChapter: db
      .select({ seriesSlug: llmCalls.seriesSlug, chapterNumber: llmCalls.chapterNumber, ...sums })
      .from(llmCalls)
      .where(where)
      .groupBy(llmCalls.seriesSlug, llmCalls.chapterNumber)
      .orderBy(desc(sums.totalTokens))
      .all(),
  }
}

export interface LlmCallFilter {
  days?: number
  /** A `byChapter` row's key; nulls select the unattributed / series-level calls. */
  chapter?: { seriesSlug: string | null; chapterNumber: number | null }
  limit: number
  offset: number
}

export function listLlmCalls({ days, chapter, limit, offset }: LlmCallFilter): { rows: LlmCall[]; total: number } {
  const where = and(
    since(days),
    chapter && (chapter.seriesSlug === null ? isNull(llmCalls.seriesSlug) : eq(llmCalls.seriesSlug, chapter.seriesSlug)),
    chapter && (chapter.chapterNumber === null ? isNull(llmCalls.chapterNumber) : eq(llmCalls.chapterNumber, chapter.chapterNumber)),
  )
  const db = getDb()
  return {
    rows: db.select().from(llmCalls).where(where).orderBy(desc(llmCalls.id)).limit(limit).offset(offset).all(),
    total: db
      .select({ n: sql<number>`count(*)` })
      .from(llmCalls)
      .where(where)
      .get()!.n,
  }
}

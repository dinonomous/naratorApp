/**
 * Full prompt + response of each model call, for debugging. Off unless NARATOR_TRACE_LLM=1 (core/config.ts
 * `traceLlmCalls`); written under userData/traces/.
 * One JSON line per call, in a file per chapter, carrying the `llm_calls` row id so a line and its Usage row
 * are the same call. Pure and import-free: usageTracker.ts does the IO, tools/checks/callTrace.check.ts runs this.
 */

export interface TraceScope {
  seriesSlug?: string
  chapterNumber?: number
  stage?: string
}

/** Where a call's line goes, relative to the traces root: one file per chapter, else per series. */
export function traceFile(scope: TraceScope): string {
  const series = (scope.seriesSlug ?? '').replace(/[^\w-]+/g, '_') || '_unscoped'
  if (scope.chapterNumber == null) return `${series}/series.jsonl`
  return `${series}/ch${String(scope.chapterNumber).padStart(3, '0')}.jsonl`
}

/** An image as a size, not its bytes: a vision batch is megabytes of base64 nobody reads in a trace. */
function scrubUrl(url: string): string {
  if (!url.startsWith('data:')) return url
  const kb = Math.round(((url.length - url.indexOf(',') - 1) * 0.75) / 1024)
  return `[image ${url.slice(5, url.indexOf(';')) || 'data'} ~${kb}kB]`
}

/** Message content (string, or a parts array with text and images) as plain text. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content)
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      const p = (part ?? {}) as Record<string, unknown>
      if (p.type === 'text' && typeof p.text === 'string') return p.text
      // Thinking blocks are kept, labelled: what the model reasoned is part of what is being debugged.
      if ((p.type === 'thinking' || p.type === 'thought') && typeof (p.thinking ?? p.text) === 'string')
        return `[thinking] ${p.thinking ?? p.text}`
      const url = (p.image_url as { url?: string } | undefined)?.url ?? (typeof p.image_url === 'string' ? p.image_url : undefined)
      if (url) return scrubUrl(url)
      return JSON.stringify(p)
    })
    .join('\n')
}

/** LangChain messages (any shape it hands a callback) as `{role, content}` with images scrubbed. */
export function traceMessages(messages: unknown): { role: string; content: string }[] {
  const flat = (Array.isArray(messages) ? messages : [messages]).flat() as Record<string, unknown>[]
  return flat.map((m) => {
    const getType = m?._getType ?? m?.getType
    const role = typeof getType === 'function' ? String((getType as () => string).call(m)) : String(m?.role ?? m?.type ?? 'message')
    return { role, content: contentText(m?.content) }
  })
}

export interface TraceEntry {
  llmCallId: number | null
  at: string
  stage: string | null
  label: string
  model: string
  servedBy: string | null
  ok: boolean
  error: string | null
  prompt: { role: string; content: string }[]
  /** The text the model returned; structured calls answer in `toolCalls` instead. */
  response: string
  toolCalls?: unknown
}

export function traceLine(entry: TraceEntry): string {
  return `${JSON.stringify(entry)}\n`
}

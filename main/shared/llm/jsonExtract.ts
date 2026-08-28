import { interopSafeParse, type InteropZodType } from '@langchain/core/utils/types'

/**
 * "Find the JSON object in a chatty reply" — shared by the repair path and the
 * schema-in-prompt path in llmService.ts, since it is the same problem both
 * times. Kept in its own module so `jsonExtract.check.ts` can run it under plain
 * `tsc` + `node`: llmService.ts reaches `~/core/config`, which requires
 * `electron` and cannot load outside the app.
 */

/** Every balanced `{...}` object in `text`, outermost first, left to right. */
export function* jsonObjectCandidates(text: string): Generator<string> {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let j = i; j < text.length; j++) {
      const ch = text[j]
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') {
        inString = !inString
        continue
      }
      if (inString) continue
      if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) {
        yield text.slice(i, j + 1)
        i = j
        break
      }
    }
  }
}

/**
 * Pull the JSON object out of a (possibly chatty) reply and validate it.
 *
 * This used to be a single greedy `/\{[\s\S]*\}/`, which ran from the FIRST
 * brace anywhere in the reply to the LAST one — so one stray `{` in a reasoning
 * model's preamble (it is reasoning ABOUT a JSON schema, so there usually is
 * one) swallowed the real object into an unparseable span and returned null.
 * Scan balanced objects instead and take the first that validates: "first that
 * validates" rather than "first that parses" because a reply can legitimately
 * contain a smaller unrelated object before the real one.
 */
export function extractJson<T extends Record<string, unknown>>(
  schema: InteropZodType<T>,
  text: string,
): T | null {
  const body = text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '')
  for (const candidate of jsonObjectCandidates(body)) {
    try {
      const parsed = interopSafeParse(schema, JSON.parse(candidate))
      if (parsed.success) return parsed.data
    } catch {
      // Not JSON, or not this object — keep scanning.
    }
  }
  return null
}

/** Formats zod issues as `path: message` lines, capped so a 61-panel batch can't flood the prompt. */
function formatIssues(error: unknown, limit = 8): string {
  const issues = (error as { issues?: Array<{ path?: unknown[]; message?: string }> })?.issues
  if (!Array.isArray(issues) || issues.length === 0) return ''
  const lines = issues.slice(0, limit).map((issue) => {
    const path = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : '(root)'
    return `  - ${path}: ${issue.message ?? 'invalid'}`
  })
  if (issues.length > limit) lines.push(`  - …and ${issues.length - limit} more`)
  return lines.join('\n')
}

/**
 * Says, in words a model can act on, exactly why `text` failed `schema`.
 *
 * The repair call used to be told only "did not match the required JSON schema"
 * — with a two-character `[]` as the evidence, that is not enough information to
 * fix anything, so the model re-derived the whole answer from nothing (one such
 * repair burned 13.5k output tokens in 207s). Naming the actual defect turns a
 * blind regeneration into a targeted edit.
 *
 * Distinguishes the three failures that need different responses: an empty body
 * (the completion went to reasoning tokens), a non-JSON body (prose leaked past
 * the format), and a structurally valid but schema-invalid body (a real shape
 * bug worth enumerating).
 */
export function describeSchemaViolation<T extends Record<string, unknown>>(
  schema: InteropZodType<T>,
  text: string,
): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return 'the response body was completely empty — no JSON and no text was returned'
  }

  const body = trimmed.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```(?:json)?/gi, '')
  for (const candidate of jsonObjectCandidates(body)) {
    let value: unknown
    try {
      value = JSON.parse(candidate)
    } catch {
      continue
    }
    const parsed = interopSafeParse(schema, value)
    if (parsed.success) return 'the response actually matched the schema on re-check'
    const detail = formatIssues((parsed as { error?: unknown }).error)
    return detail
      ? `the JSON parsed but did not match the schema:\n${detail}`
      : 'the JSON parsed but did not match the schema'
  }

  // No balanced object at all. Empty first: a model that burned its budget on
  // reasoning and returned no content is a different problem from one that
  // returned the wrong shape, and conflating them wastes a debugging cycle.
  if (!body.trim()) {
    return 'the response had NO content at all (the token budget went to reasoning) — this is a host or model failure, not a schema mismatch'
  }
  try {
    const value = JSON.parse(body)
    const kind = Array.isArray(value) ? 'a JSON array' : `a JSON ${typeof value}`
    return `the response was ${kind}, but the schema requires a JSON object with the named keys`
  } catch {
    return `the response was not valid JSON. It began: ${body.slice(0, 120)}`
  }
}

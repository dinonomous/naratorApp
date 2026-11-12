/**
 * A model call's content parts (LLMService's ContentPart) as MCP content blocks, in the same order:
 * vision depends on each image sitting right after its "--- Panel N ---" label. Import-free
 * (tools/checks/agentQueue.check.ts).
 */

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export type McpBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

const DATA_URL = /^data:([^;,]+);base64,(.*)$/s

export function toMcpContent(parts: Part[], system?: string): McpBlock[] {
  const content = parts.map((part): McpBlock => {
    if (part.type === 'text') return { type: 'text', text: part.text }
    const match = DATA_URL.exec(part.image_url.url)
    // Every image the app sends is a data URL (imageEncoding.ts); anything else is named, never fetched.
    return match
      ? { type: 'image', mimeType: match[1], data: match[2] }
      : { type: 'text', text: `[image not inlined: ${part.image_url.url.slice(0, 80)}]` }
  })
  // A request's system text comes first, marked, so the harness reads the rules before the material.
  if (!system) return content
  return [{ type: 'text', text: `SYSTEM (rules for this request):\n${system}\n\n--- END OF SYSTEM; THE REQUEST FOLLOWS ---` }, ...content]
}

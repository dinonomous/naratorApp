import { randomUUID } from 'node:crypto'
import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import { ChatOpenAI } from '@langchain/openai'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base'
import { config } from '~/core/config'
import type { Provider } from '../settings'
import { structuredOutputProviders } from './openrouterRouting'
import { offStepFor, reasoningForStep, type OffStep } from './reasoning'

export type ThinkingLevel = 'low' | 'medium' | 'high'

export interface ModelSettings {
  temperature?: number
  topP?: number
  topK?: number
}

/** The client for a provider, plus the rung of the "thinking off" ladder it was built on (OpenRouter only). */
export interface BuiltModel {
  llm: BaseChatModel
  offStep: OffStep | null
}

/** One client per provider; each has quirks that live here and nowhere else (see the comments inline). */
export function buildChatModel(
  provider: Provider,
  model: string,
  apiKey: string,
  thinkingLevel: ThinkingLevel | undefined,
  options: ModelSettings,
  // One handler for whichever client is built below — see usageTracker.ts.
  callbacks: BaseCallbackHandler[],
): BuiltModel {
  if (provider === 'sarvam') {
    const llm = new ChatOpenAI({
      model,
      apiKey,
      temperature: options.temperature ?? 0,
      topP: options.topP,
      maxRetries: 0, // this class does its own retry loop
      timeout: config.sarvamTimeoutMs, // see config: an unbounded call stalled a run for 82 minutes
      configuration: { baseURL: config.sarvamBaseUrl },
      // Unlike every other provider here, `maxTokens` is set explicitly:
      // Sarvam's default of 2048 is shared with an always-on reasoning
      // preamble that can consume all of it. See config.sarvamMaxTokens.
      maxTokens: config.sarvamMaxTokens,
      modelKwargs: {
        // Sarvam takes `reasoning_effort` top-level, unlike OpenRouter's
        // nested `reasoning.effort`. ALWAYS sent, never conditional on
        // `thinkingLevel`: sarvam-105b reasons whether or not you ask, and
        // omitting this returns `content: null` on a trivial prompt (see
        // config.sarvamReasoningEffort). thinkingLevel still overrides it
        // for a stage that wants to pay for more.
        reasoning_effort: thinkingLevel ?? config.sarvamReasoningEffort,
      },
      // None of OpenRouter's `provider` routing applies — Sarvam serves its
      // own model, so there is no host pool to pin, prefer, or deny.
      callbacks,
    })
    return { llm, offStep: null }
  }

  if (provider === 'opencode') {
    const llm = new ChatOpenAI({
      model,
      apiKey,
      temperature: options.temperature ?? 0,
      topP: options.topP,
      maxRetries: 0, // this class does its own retry loop
      configuration: {
        baseURL: config.opencodeBaseUrl,
        defaultHeaders: {
          'User-Agent': 'Narator-Desktop',
          // Go's router keeps a conversation's routing/cache warm by this header.
          'x-opencode-session': randomUUID(),
        },
      },
      // Go Chat Completions takes reasoning_effort top-level; omitting it is
      // the switch-off level. Constrained to the app's low/medium/high levels.
      modelKwargs: thinkingLevel ? { reasoning_effort: thinkingLevel } : {},
      callbacks,
    })
    return { llm, offStep: null }
  }

  if (provider === 'openrouter') {
    const offStep = thinkingLevel ? null : offStepFor(model)
    const reasoning = offStep ? reasoningForStep(offStep) : { effort: thinkingLevel as string }
    const llm = new ChatOpenAI({
      model,
      apiKey,
      temperature: options.temperature ?? 0,
      topP: options.topP,
      maxRetries: 0, // this class does its own retry loop
      configuration: { baseURL: config.openrouterBaseUrl },
      modelKwargs: {
        // OpenRouter fans one model id out across many hosts, and they do NOT
        // behave alike: deepseek-v4-flash returned a well-formed batch from
        // DeepInfra and Alibaba, and empty content from StreamLake, for the
        // identical request. `require_parameters` restricts routing to hosts
        // that actually implement what was asked for — without it, one batch
        // in a chapter can silently land on a host that ignores
        // response_format and comes back with nothing.
        provider: { require_parameters: true },
        // Puts the billed `cost` in `usage`, which the usage ledger records.
        usage: { include: true },
        // Reasoning models on OpenRouter default to an UNBOUNDED thinking
        // budget. Measured on one narration batch: out=18398 tokens for ~400
        // words of prose, so ~18k went to reasoning nobody reads — 100s of
        // latency and the whole output-token bill, per batch. thinkingLevel
        // was only ever wired to the Gemini client, so the existing knob
        // silently did nothing here. `off` is not "send nothing" either — that
        // is the default level again; see reasoning.ts for what it sends and how
        // callWithRetry steps it down for models that refuse.
        ...(reasoning ? { reasoning } : {}),
      },
      callbacks,
    })
    return { llm, offStep }
  }

  const isGemini3 = /gemini-3/i.test(model)
  const thinkingConfig =
    thinkingLevel && isGemini3 ? { thinkingLevel: thinkingLevel.toUpperCase() as 'LOW' | 'MEDIUM' | 'HIGH' } : undefined

  const llm = new ChatGoogleGenerativeAI({
    model,
    apiKey,
    temperature: options.temperature ?? 0,
    topP: options.topP,
    topK: options.topK,
    maxRetries: 0, // this class does its own retry loop
    thinkingConfig,
    // Fires on every invocation this model makes, including through
    // `.withStructuredOutput()` — see usageTracker.ts's header comment.
    callbacks,
  })
  return { llm, offStep: null }
}

/**
 * Restricts routing to hosts that actually enforce a JSON schema, once per
 * instance and only when a structured call is about to happen (a plain
 * `generate()` has nothing to enforce, so it keeps the full host pool).
 *
 * Applied after construction because the lookup is async and the constructor
 * is not. `modelKwargs` is spread into the body by `invocationParams()` on
 * every request, so a later write is honoured — but it MUST be an in-place
 * mutation of the original object, never a replacement.
 *
 * ChatOpenAI builds a second, internal `completions` model from the same
 * `fields` (chat_models/index.cjs), and it is THAT copy whose `modelKwargs`
 * is spread into the request (chat_models/completions.cjs). The two share one
 * object reference from construction, so mutating it in place updates both;
 * assigning `llm.modelKwargs = {...}` would rebind only the outer one and the
 * request would silently keep the old routing. Both are written below anyway,
 * so this does not depend on that sharing continuing to hold.
 */
export function pinRouting(llm: BaseChatModel, model: string): Promise<void> {
  return structuredOutputProviders(model)
    .then((providers) => {
      if (!providers || providers.length === 0) return
      const targets = [llm as ChatOpenAI, (llm as unknown as { completions?: ChatOpenAI }).completions]
      for (const target of targets) {
        if (!target) continue
        const kwargs = (target.modelKwargs ??= {}) as Record<string, unknown>
        const provider = (kwargs.provider ?? {}) as Record<string, unknown>
        // Mutate the held object; do not rebind `target.modelKwargs`.
        // `order` is first-choice, not exclusive — allow_fallbacks stays on.
        const preferred = config.openrouterPreferProviders
        kwargs.provider = {
          ...provider,
          only: providers,
          ...(preferred.length > 0 ? { order: preferred } : {}),
        }
      }
    })
    .catch(() => {
      /* never let a routing hint break generation */
    })
}

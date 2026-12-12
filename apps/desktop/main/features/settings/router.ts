import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import {
  clearApiKey,
  isProviderAllowed,
  MODEL_SLOTS,
  LLM_PROVIDERS,
  PROVIDER_LABELS,
  PROVIDERS,
  SLOT_IDS,
  THINKING_LEVELS,
  setApiKey,
  setModelChoice,
  settingsForUi,
  savePerformanceMode,
  setVisionImageLayout,
  type ModelSlot,
} from '~/shared/settings'
import { VISION_IMAGE_LAYOUTS } from '~/shared/media/sheetLayout'
import { effectiveTtsWorkers } from '~/ml/workerPool'
import { PERFORMANCE_LABELS, PERFORMANCE_MODES, performanceMode, performanceProfile } from '~/shared/settings/performance'
import { forgetCatalog, listModels } from './modelCatalog'

const provider = z.enum(PROVIDERS)
/** A provider that serves models (Settings → Models); speech-only vendors hold a key and nothing else. */
const llmProvider = z.enum(LLM_PROVIDERS)
const slot = z.enum(SLOT_IDS as [ModelSlot, ...ModelSlot[]])

/**
 * Settings → Providers and Settings → Models. Keys go IN here and never come
 * back out: `get` reports status and the last four characters only.
 */
export const settingsRouter = router({
  get: publicProcedure.query(() => settingsForUi()),

  setApiKey: publicProcedure.input(z.object({ provider, key: z.string().trim().min(1) })).mutation(({ input }) => {
    setApiKey(input.provider, input.key)
    forgetCatalog(input.provider)
    return settingsForUi().keys[input.provider]
  }),

  clearApiKey: publicProcedure.input(z.object({ provider })).mutation(({ input }) => {
    clearApiKey(input.provider)
    forgetCatalog(input.provider)
    return settingsForUi().keys[input.provider]
  }),

  setModel: publicProcedure
    .input(
      z.object({
        slot,
        provider: llmProvider,
        model: z.string().trim().min(1),
        thinking: z.enum(THINKING_LEVELS),
      }),
    )
    .mutation(({ input: { slot, ...choice } }) => {
      if (!isProviderAllowed(slot, choice.provider)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `${MODEL_SLOTS[slot].label} can't run on ${PROVIDER_LABELS[choice.provider]}.`,
        })
      }
      setModelChoice(slot, choice)
      return choice
    }),

  /** The provider's model list — see modelCatalog.ts for caching and key use. */
  models: publicProcedure
    .input(z.object({ provider: llmProvider, refresh: z.boolean().optional() }))
    .query(({ input }) => listModels(input.provider, input.refresh)),

  /** Settings → Models: how the vision stage sends a batch's panels (plan 37 V1c). */
  setVisionImageLayout: publicProcedure.input(z.object({ layout: z.enum(VISION_IMAGE_LAYOUTS) })).mutation(({ input }) => {
    setVisionImageLayout(input.layout)
    return input.layout
  }),

  /** Settings → Performance: the mode, and what each mode means on THIS machine (its slot count follows the cores). */
  performance: publicProcedure.query(() => ({
    mode: performanceMode(),
    modes: PERFORMANCE_MODES.map((id) => ({
      id,
      ...PERFORMANCE_LABELS[id],
      ...performanceProfile(id),
      ttsWorkers: effectiveTtsWorkers(id),
    })),
  })),

  /** Applies to newly admitted local work; running native passes finish first. */
  setPerformance: publicProcedure.input(z.object({ mode: z.enum(PERFORMANCE_MODES) })).mutation(({ input }) => {
    savePerformanceMode(input.mode)
    return performanceMode()
  }),
})

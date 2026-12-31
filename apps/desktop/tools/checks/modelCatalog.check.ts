import assert from 'assert'
import { parseGeminiModels, parseOpenCodeModels, parseOpenRouterModels, parseSarvamModels } from '../../main/features/settings/catalogParse'
import { isProviderAllowed, unmetNeeds, type ModelInfo } from '../../main/shared/settings/slots'

/**
 * The Settings model pickers: each provider's list, normalized, and whether a
 * model fits a slot. Fixtures are trimmed copies of the replies seen live on
 * 2026-09-26.
 */

// OpenRouter, from ?output_modalities=all — image models only appear with it.
const openrouter = parseOpenRouterModels({
  data: [
    {
      id: 'bytedance-seed/seedream-5-0-pro',
      name: 'Seedream 5.0 Pro',
      architecture: { input_modalities: ['text', 'image'], output_modalities: ['image'] },
      supported_parameters: ['seed'],
    },
    {
      id: 'z-ai/glm-5.3-flash',
      name: 'GLM 5.3 Flash',
      context_length: 128000,
      architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
      supported_parameters: ['structured_outputs', 'reasoning'],
    },
    {
      id: 'thedrummer/cydonia-24b',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      supported_parameters: [],
    },
    { name: 'no id — dropped' },
  ],
})
assert.deepEqual(
  openrouter.map((m) => m.id),
  ['bytedance-seed/seedream-5-0-pro', 'z-ai/glm-5.3-flash', 'thedrummer/cydonia-24b'],
)
const [seedream, glm, cydonia] = openrouter
assert.equal(seedream.outputImage, true)
assert.equal(glm.inputImage && glm.structured, true)
assert.equal(glm.contextLength, 128000)
assert.equal(cydonia.name, 'thedrummer/cydonia-24b', 'a missing name falls back to the id')
assert.equal(cydonia.structured, false)

// Gemini: prefix stripped, non-generateContent models dropped, paging surfaced.
const gemini = parseGeminiModels({
  models: [
    { name: 'models/gemini-3.5-flash', displayName: 'Gemini 3.5 Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
  ],
  nextPageToken: 'abc',
})
assert.deepEqual(
  gemini.models.map((m) => m.id),
  ['gemini-3.5-flash'],
)
assert.equal(gemini.models[0].inputImage && gemini.models[0].structured, true)
assert.equal(gemini.nextPageToken, 'abc')
assert.equal(parseGeminiModels({ models: [] }).nextPageToken, undefined, 'an empty token ends paging')

// Sarvam: OpenAI list shape, text-only.
const sarvam = parseSarvamModels({ object: 'list', data: [{ id: 'sarvam-105b', object: 'model' }, {}] })
assert.deepEqual(
  sarvam.map((m) => m.id),
  ['sarvam-105b'],
)
assert.equal(sarvam[0].inputImage, false)

// OpenCode Go: chat entries only, bare ids, image/structured flags from its metadata.
const opencode = parseOpenCodeModels({
  data: [
    {
      id: 'glm-5.3-flash',
      name: 'GLM-5.3-Flash',
      type: 'chat',
      modalities: { input: ['text', 'image/png'], output: ['text'] },
      capabilities: { structured_output: true },
      limit: { context: 1000000, output: 131072 },
    },
    {
      id: 'glm-5.3',
      name: 'GLM-5.3',
      type: 'chat',
      modalities: { input: ['text'], output: ['text'] },
      capabilities: { structured_output: true },
      limit: { context: 1000000 },
    },
    { id: 'text-embedding-3-small', type: 'embedding', modalities: { input: ['text'], output: ['text'] } },
    { id: 'no-type' },
    { name: 'missing id', type: 'chat' },
  ],
})
assert.deepEqual(
  opencode.map((m) => m.id),
  ['glm-5.3-flash', 'glm-5.3'],
)
assert.equal(opencode[0].name, 'GLM-5.3-Flash')
assert.equal(opencode[0].inputImage && opencode[0].structured, true)
assert.equal(opencode[0].contextLength, 1000000)
assert.equal(opencode[1].inputImage, false)
assert.equal(opencode[1].outputImage, false)

// Fit: what the Settings row warns about.
assert.deepEqual(unmetNeeds('vision', glm), [])
assert.deepEqual(unmetNeeds('vision', sarvam[0]), ["doesn't accept images"])
assert.deepEqual(unmetNeeds('general', cydonia), ["can't enforce a JSON schema"])
assert.deepEqual(unmetNeeds('narrate', cydonia), [], 'prose needs nothing special')
assert.deepEqual(unmetNeeds('thumbnailImage', glm), ["doesn't generate images"])
assert.deepEqual(unmetNeeds('thumbnailImage', seedream), [])

const textOnly: ModelInfo = { id: 't', name: 't', inputImage: false, outputImage: false, structured: true }
assert.deepEqual(unmetNeeds('vision', textOnly), ["doesn't accept images"])

// Providers per slot: Sarvam can't see, and only OpenRouter's /images is implemented.
assert.equal(isProviderAllowed('vision', 'sarvam'), false)
assert.equal(isProviderAllowed('narrate', 'sarvam'), true)
assert.equal(isProviderAllowed('vision', 'opencode'), true)
assert.equal(isProviderAllowed('general', 'opencode'), true)
assert.equal(isProviderAllowed('narrate', 'opencode'), true)
assert.equal(isProviderAllowed('thumbnailImage', 'opencode'), false, 'Go has no image-output models')
assert.equal(isProviderAllowed('thumbnailImage', 'gemini'), false)

console.log('modelCatalog.check.ts: all assertions passed')

import { z } from 'zod'
import { agentQueue } from '~/shared/llm/agentQueue'
import { listActiveRuns } from '~/pipeline/jobRunner'
import { toMcpContent } from '../content'
import { McpToolError } from '../errors'
import { blocks, defineTool } from '../tool'

/** The model surface: the app's pipeline asks, the harness answers (shared/llm/agentQueue.ts). */

const HOW_TO_ANSWER =
  'Do what the prompt below asks, exactly as a model answering it directly would, then call submit_response ' +
  'with this id. output.kind "text": pass your answer as a string. output.kind "json": pass an object matching ' +
  'output.schema. Answer in a fresh subagent when you can, so your own context stays small. If you cannot ' +
  'answer, call fail_request with the reason. Never write to the app any other way.'

const agentRuns = () => listActiveRuns().filter((run) => run.startedBy)

export const queueTools = [
  defineTool({
    name: 'next_request',
    title: 'Take the next model request',
    description:
      'Takes the next model call the app is waiting on (from a run you started) and returns its prompt: a ' +
      'JSON header with id, label, the expected output, then the prompt itself as text and image blocks in ' +
      'order. Waits up to waitSeconds for one to arrive. Returns {none:true} when nothing is waiting. The ' +
      'request is yours for 10 minutes; answer with submit_response.',
    input: z.object({
      waitSeconds: z.number().int().min(0).max(50).default(25).describe('How long to wait for a request to arrive'),
      labels: z.array(z.string()).optional().describe('Only take these kinds (e.g. ["narrate"]); all kinds when omitted'),
    }),
    kind: 'write',
    run: async ({ waitSeconds, labels }) => {
      const got = await agentQueue.lease(labels, waitSeconds * 1000)
      if (!got) {
        const runs = agentRuns()
        return {
          none: true,
          activeRuns: runs,
          hint: runs.length
            ? 'Nothing waiting right now: the run is between model calls or in a stage that needs no model (tts, video). Call again, or check get_chapter_status.'
            : 'No run you started is active. Start one with start_chapter_run or a generate_* tool. If a run was lost to an app restart, check get_chapter_status.',
        }
      }
      return blocks([
        { type: 'text', text: JSON.stringify({ request: got.request, howToAnswer: HOW_TO_ANSWER }) },
        ...toMcpContent(got.parts),
      ])
    },
  }),

  defineTool({
    name: 'submit_response',
    title: 'Answer a model request',
    description:
      'Hands your answer to a request from next_request. The app checks it with the same schema and checks it ' +
      'uses for its own models. Rejected answers come back as REJECTED_OUTPUT with the errors and attempts left: ' +
      'fix them and submit again with the same id.',
    input: z.object({
      id: z.string().describe('The request id from next_request'),
      output: z
        .union([z.string(), z.record(z.string(), z.unknown())])
        .describe('A string for output.kind "text"; an object matching output.schema for "json"'),
      model: z.string().max(80).optional().describe('The model that wrote the answer, for the usage ledger'),
    }),
    kind: 'write',
    run: ({ id, output, model }) => {
      const result = agentQueue.submit(id, output, model)
      if (!result.accepted) {
        throw new McpToolError('REJECTED_OUTPUT', 'The answer did not pass the app’s checks', {
          errors: result.errors,
          attemptsLeft: result.attemptsLeft,
        })
      }
      return result
    },
  }),

  defineTool({
    name: 'fail_request',
    title: 'Decline a model request',
    description:
      'Declines a request you cannot answer (refused, too large, out of usage). The app treats it like a failed ' +
      'model call: the stage retries or fails as it would with its own model.',
    input: z.object({ id: z.string().describe('The request id'), reason: z.string().max(500).describe('Why, in one line') }),
    kind: 'write',
    run: ({ id, reason }) => (agentQueue.fail(id, reason), { ok: true }),
  }),

  defineTool({
    name: 'list_requests',
    title: 'List waiting model requests',
    description: 'What the app is waiting on from you, without the prompts: id, label, chapter, attempt, whether taken.',
    input: z.object({}),
    kind: 'read',
    run: () => ({ requests: agentQueue.list() }),
  }),

  defineTool({
    name: 'hold_run',
    title: 'Pause the idle timeout',
    description:
      'A request nobody takes for 5 minutes fails its stage. Call this before a long talk with the user ' +
      'mid-run to stop that clock for up to 60 minutes.',
    input: z.object({ minutes: z.number().int().min(1).max(60).describe('Minutes to hold') }),
    kind: 'write',
    run: ({ minutes }) => ({ heldUntil: new Date(agentQueue.hold(minutes)).toISOString() }),
  }),
]

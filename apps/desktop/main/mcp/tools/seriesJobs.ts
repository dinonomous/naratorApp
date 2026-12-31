import { z } from 'zod'
import { requireSignedIn } from '~/features/account/session'
import { withAgentScope } from '~/shared/llm/agentQueue'
import { McpToolError } from '../errors'
import { stopHookFor } from '../stopHook'
import { caller, defineTool } from '../tool'
import { policy } from '~/pipeline/routers/seriesJobs'
import { nextTask } from './queue'
import { waitingOnYou } from './state'

/** The series job (plan 37 J2): thin wrappers over the seriesJobs tRPC. The app starts every chapter itself; the agent only answers requests. */

const slug = z.string().describe('The series slug')
type Job = NonNullable<Awaited<ReturnType<ReturnType<typeof caller>['seriesJobs']['get']>>>

/** The request chain for the job's current chapter, or none:true while the app has no model request yet (chunking). */
async function chained(job: Job, extra: Record<string, unknown>) {
  const { step } = job
  const extras = { ...extra, job }
  if (step.kind === 'run' || step.kind === 'classify') return nextTask({ seriesSlug: job.seriesSlug, chapterNumber: step.chapter }, extras)
  return {
    ...extras,
    none: true,
    next: 'No model request yet (the app is chunking, or the job is not running). Call next_request; it waits for the next one.',
  }
}

export const seriesJobTools = [
  defineTool({
    name: 'start_series_job',
    title: 'Make the video of a series',
    description:
      'Starts a series job: the app runs chapters from..to (minus skip) ONE AFTER ANOTHER by itself (chunk, castId, ' +
      'vision, narration, voice, video); you never start a chapter. You only answer the model requests it raises: the ' +
      'reply carries the first one (or none:true: call next_request, which waits). By default the job goes ' +
      'past castId by itself and pauses (state paused, pausedReason "castId review: N unsure faces") only for a chapter ' +
      'whose faces the faceCheck left unsure; vision reviews also pass under the default gate. With policy.castReview "stop" every chapter pauses at castId and vision reviews. A paused job waits for the user, or for you if the user told you to continue, to call ' +
      'resume_series_job. Read progress with get_series_job. Refused while the series already has a job in progress.',
    input: z.object({
      slug,
      from: z.number().int().min(1).describe('First chapter number'),
      to: z.number().int().min(1).optional().describe('Last chapter number; omitted = every chapter the app has'),
      skip: z.array(z.number().int()).optional().describe('Chapter numbers to leave out (side stories)'),
      policy: policy
        .optional()
        .describe(
          'modelFallback: "wait" (default: a request waits for an agent forever), "notify" (a desktop notification after fallbackMinutes, default 15) or ' +
            '"api" (when NO agent has called next_request or submit_response for fallbackMinutes, the app answers waiting requests with the user\'s own API model: it BILLS THEIR KEY). Set "api" only if the user asked for it. ' +
            'faceCheck: true makes the app raise a faceCheck request after castId for the names it is unsure of (boxed face, neighbour panels, reference sheet; answer A, B, C, new or unsure per face). On by default (a gate needs it); false turns it off. ' +
            'frameCheck: true makes the app raise a frameCheck request after castId for panels whose auto frame is a close call (the panel with candidates A, B, C outlined; D is the whole panel; answer A, B, C, D or none). OFF by default. ' +
            'castReview: "gate" (default: pass vision and pass castId unless a face is unsure) or "stop" (pause every chapter at the castId and vision reviews). ' +
            'target: "chapters" (default) or "range": after the last chapter\'s video the app makes ONE range of every main chapter in the job and renders it; its intro and outro are model requests (labels "intro", "outro", and the thumbnail kinds) that you answer like any other, and the job is done only after that render. ' +
            "thumbnail: true also makes the range thumbnail (BILLS the user's OpenRouter key; only if the user asked).",
        ),
    }),
    kind: 'write',
    perMinute: 6,
    run: async ({ slug, from, to, skip, policy }, ctx) => {
      try {
        requireSignedIn()
      } catch {
        throw new McpToolError('NOT_READY', 'The user must sign in to Narrator in the app first')
      }
      const job = await withAgentScope({ harness: ctx.harness }, () =>
        caller().seriesJobs.start({ seriesSlug: slug, from, to, skip, policy }),
      )
      return chained(job!, { stopHook: stopHookFor(ctx.harness) })
    },
  }),

  defineTool({
    name: 'get_series_job',
    title: 'Series job status',
    description:
      "The series' latest job: state (running, paused, done, failed), pausedReason, the step the app is on, every " +
      "chapter's status (not pulled, pending, running, review, failed, complete) and waitingOnYou (requests blocked on an " +
      'answer: non-empty means call next_request), plus per-chapter `flags` (model-free output checks on finished chapters: missing audio, a #N label left in the narration, no video) and `interventions` (flags + review stops). null when the series never had a job.',
    input: z.object({ slug }),
    kind: 'read',
    run: async ({ slug }) => {
      return { job: await caller().seriesJobs.get({ seriesSlug: slug }), ...waitingOnYou({ slug }) }
    },
  }),

  defineTool({
    name: 'pause_series_job',
    title: 'Pause a series job',
    description: 'Stops the app starting new work for the job. Chapters already running finish their current run.',
    input: z.object({ slug }),
    kind: 'write',
    run: ({ slug }) => caller().seriesJobs.pause({ seriesSlug: slug }),
  }),

  defineTool({
    name: 'resume_series_job',
    title: 'Resume a series job',
    description:
      'Continues a paused job (this is how a review checkpoint is cleared: the chapter then runs its next stages) or retries a ' +
      'failed one. Only when the user asked you to continue past a review. The reply carries the next request, like start_series_job.',
    input: z.object({ slug }),
    kind: 'write',
    run: async ({ slug }, ctx) => {
      const job = await withAgentScope({ harness: ctx.harness }, () => caller().seriesJobs.resume({ seriesSlug: slug }))
      return chained(job!, {})
    },
  }),

  defineTool({
    name: 'cancel_series_job',
    title: 'Cancel a series job',
    description: "Ends the job and stops its chapters' runs, like the app's Stop button. Chapters keep what finished.",
    input: z.object({ slug }),
    kind: 'write',
    run: ({ slug }) => caller().seriesJobs.cancel({ seriesSlug: slug }),
  }),
]

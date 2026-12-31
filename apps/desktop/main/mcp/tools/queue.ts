import { z } from 'zod'
import { agentQueue, type AgentPart, type AgentRequest, type ChapterFilter } from '~/shared/llm/agentQueue'
import { listActiveRuns } from '~/pipeline/jobRunner'
import { toMcpContent } from '../content'
import { McpToolError } from '../errors'
import { createStopBudget } from '../stopBudget'
import { blocks, defineTool, getTask, runningTaskCount, runningTaskIds, type ToolOutput } from '../tool'
import { transcriptJobs, transcriptOwns } from '../stopHook'
import { listRunningSeriesJobs } from '~/shared/db/repository/seriesJobs'
import { currentJobStep } from '~/pipeline/seriesJob'
import { workAhead } from '../workAhead'
import { requireChapter } from './state'

/** The model surface: the app's pipeline asks, the harness answers (shared/llm/agentQueue.ts). */

const HOW_TO_ANSWER =
  'Do what the prompt below asks, exactly as a model answering it directly would, then call submit_response ' +
  'with this id. output.kind "text": pass your answer as a string. output.kind "json": pass an object matching ' +
  'output.schema. Answer it in the agent that fetched it: never paste or describe a request to another agent (a ' +
  'subagent), which loses its images and exact schema; a subagent fetches its own with next_request. If you ' +
  'passed a `worker` id to next_request, pass the same one to submit_response. ' +
  'If you cannot answer, call fail_request with the reason. Never write to the app any other way.'

const agentRuns = () => listActiveRuns().filter((run) => run.startedBy)

/**
 * CHAINED TASKS (plan 27; plan 30 in git history carries its rules). The app can only talk to a harness inside a tool result,
 * and a harness told "nothing yet, call again" tends to end its turn instead (Codex, 2026-10-27: one vision batch,
 * then it stopped and every later batch timed out). So the result of every step carries the NEXT task:
 * start_chapter_run returns the first request, each accepted submit_response returns the next one. The harness
 * never polls, and is told it is done as soon as the run is past its last model stage: tts, clean and video are
 * the app's own work and need nobody.
 */
const CHAIN_WAIT_MS = 50_000 // under Codex's default 60 s MCP tool timeout

/**
 * The chapter an agent's running series job is on, when no run of it exists yet (chunking just ended, the next
 * chapter is about to start): a chapter-scoped request (chapterKind) can still come, so its worker is not told done.
 */
const jobRuns = () =>
  listRunningSeriesJobs()
    .filter((job) => job.startedBy)
    .flatMap((job) => {
      const step = currentJobStep(job.seriesSlug)
      if (step?.kind !== 'chunk' && step?.kind !== 'run' && step?.kind !== 'classify') return []
      const covered = agentRuns().some((r) => r.seriesSlug === job.seriesSlug && r.chapterNumber === step.chapter)
      return covered ? [] : [{ seriesSlug: job.seriesSlug, chapterNumber: step.chapter }]
    })

/** Whether a model request (of these kinds, when given) can still come for this chapter (all agent work when omitted). */
function modelWorkAhead(chapter?: ChapterFilter, labels?: string[]): boolean {
  return workAhead({ waiting: agentQueue.list(), runs: [...agentRuns(), ...jobRuns()], runningTasks: runningTaskCount(), chapter, labels })
}

const DONE = {
  done: true,
  next:
    'No more model work: the app finishes the rest (voice, cleaning, video) by itself. You can stop. ' +
    'Read the outcome with get_chapter_status (it may be paused for the user, e.g. the castId or vision review) or get_task.',
}

/** Done for a caller that takes only some kinds: the run may still need others, from whoever answers them. */
const doneFor = (labels?: string[]) =>
  labels?.length
    ? {
        done: true,
        next: `No more ${labels.join(' / ')} requests will come: stop here and report back. Other kinds go to whoever takes them.`,
      }
    : DONE

const asTask = async (got: { request: AgentRequest; parts: AgentPart[] }, extra: Record<string, unknown> = {}) => {
  const { system, ...request } = got.request // the system text is its own block below, not repeated in the header
  return blocks([
    { type: 'text', text: JSON.stringify({ ...extra, request, howToAnswer: HOW_TO_ANSWER }) },
    ...toMcpContent(got.parts, system),
  ])
}

/**
 * The next task for this chapter: a request as soon as one is ready (up to CHAIN_WAIT_MS), `done` once no model
 * work can come, or `none` when the run is still busy in a model stage after the wait (rare: call next_request).
 */
export async function nextTask(
  chapter?: ChapterFilter,
  extra: Record<string, unknown> = {},
  labels?: string[],
  worker?: string,
): Promise<ToolOutput> {
  const end = Date.now() + CHAIN_WAIT_MS
  for (;;) {
    const got = await agentQueue.next(labels, Math.min(5_000, Math.max(0, end - Date.now())), chapter, worker)
    if (got) return await asTask(got, extra)
    if (!modelWorkAhead(chapter, labels)) {
      if (typeof extra.taskId === 'string') {
        const task = getTask(extra.taskId)
        if (task.status === 'failed')
          return {
            ...extra,
            done: true,
            task: { status: 'failed', error: task.error ?? 'unknown error' },
            next: `The background task failed: ${task.error ?? 'unknown error'}. Tell the user; get_task has the details.`,
          }
        if (task.status === 'done')
          return { ...extra, done: true, next: 'The background task finished without a model request. Read its result with get_task.' }
      }
      return { ...extra, ...doneFor(labels) }
    }
    if (Date.now() >= end)
      return {
        ...extra,
        none: true,
        activeRuns: agentRuns(),
        next: 'The run is still working towards its next model call. Call next_request to wait for it.',
      }
  }
}

// The harness's optional Stop hook (mcp_tool → stop_check) blocks the end of a turn while model work is ahead. A
// harness that keeps stopping with no accepted answer in between cannot make progress (out of usage, a request it
// can't answer): let it stop after this many blocks. The run then waits, visibly (waitingOnYou), until the user says
// continue or stops it.
const stopBudget = createStopBudget(3)

const chapterOf = (scope: AgentRequest['scope']): ChapterFilter | undefined =>
  scope.seriesSlug !== undefined && scope.chapterNumber !== undefined
    ? { seriesSlug: scope.seriesSlug, chapterNumber: scope.chapterNumber }
    : undefined

export const queueTools = [
  defineTool({
    name: 'next_request',
    title: 'Take the next model request',
    description:
      'Returns the oldest model call the app is waiting on: a JSON header with id, label, the expected output, ' +
      'then the prompt itself as text and image blocks in order. It returns the same request until it is answered, ' +
      'so this is also how you get back a request you were handed before (your turn ended, you lost it). With a ' +
      '`worker` id it skips requests another worker took in the last 5 minutes, so parallel workers each get their ' +
      'own; without one, every caller gets the same oldest request. Usually ' +
      'not needed mid-run: start_chapter_run and submit_response already hand you the next request. Returns ' +
      'done:true when no model work is left. Answer with submit_response.',
    input: z.object({
      waitSeconds: z.number().int().min(0).max(50).default(25).describe('How long to wait for a request to arrive'),
      labels: z
        .array(z.string())
        .optional()
        .describe('Only take these kinds (e.g. ["vision"]); all kinds when omitted. Pass the same labels to submit_response'),
      chapter: z
        .object({ slug: z.string(), chapterNumber: z.number() })
        .optional()
        .describe("Only take this chapter's requests (a worker dedicated to one run)"),
      worker: z
        .string()
        .max(60)
        .optional()
        .describe(
          'Your own id when several agents take the same kinds at once (e.g. "vision-1"): requests another worker holds are skipped',
        ),
    }),
    kind: 'write',
    run: async ({ waitSeconds, labels, chapter, worker }) => {
      // A typo'd slug would match nothing and read as "no work left": the 2026-10-28 Codex run stopped on exactly that.
      if (chapter) requireChapter(chapter.slug, chapter.chapterNumber)
      const only = chapter && { seriesSlug: chapter.slug, chapterNumber: chapter.chapterNumber }
      const got = await agentQueue.next(labels, waitSeconds * 1000, only, worker)
      if (got) return await asTask(got)
      if (!modelWorkAhead(only, labels)) return doneFor(labels)
      return {
        none: true,
        activeRuns: agentRuns(),
        next: 'The run is working towards its next model call. Call next_request again; it waits for it.',
      }
    },
  }),

  defineTool({
    name: 'submit_response',
    title: 'Answer a model request',
    description:
      'Hands in your answer to a request. The app checks it with the same schema and checks it uses for its own ' +
      'models. Accepted: the reply carries the NEXT request of the same run to answer (or done:true when no model ' +
      'work is left), only of the kinds in `labels` when you pass them. Rejected: REJECTED_OUTPUT with the errors ' +
      'and attempts left; fix them and submit the same id.',
    input: z.object({
      id: z.string().describe('The request id from next_request'),
      output: z
        .union([z.string(), z.record(z.string(), z.unknown())])
        .describe('A string for output.kind "text"; an object matching output.schema for "json"'),
      model: z.string().max(80).optional().describe('The model that wrote the answer, for the usage ledger'),
      labels: z
        .array(z.string())
        .optional()
        .describe('The kinds you take (the labels you passed to next_request): the next request handed back is one of these'),
      worker: z
        .string()
        .max(60)
        .optional()
        .describe('The worker id you passed to next_request, so the next request handed back is one no other worker holds'),
    }),
    kind: 'write',
    run: async ({ id, output, model, labels, worker }) => {
      const scope = agentQueue.list().find((r) => r.id === id)?.scope
      const result = agentQueue.submit(id, output, model)
      if (!result.accepted && result.alreadyAnswered)
        return nextTask(
          scope && chapterOf(scope),
          {
            accepted: false,
            alreadyAnswered: true,
            note: 'The app answered this request with its own API model after no agent called for a while. Nothing to fix: here is what is waiting now.',
          },
          labels,
          worker,
        )
      if (!result.accepted) {
        throw new McpToolError('REJECTED_OUTPUT', 'The answer did not pass the app’s checks', {
          errors: result.errors,
          attemptsLeft: result.attemptsLeft,
        })
      }
      stopBudget.progress()
      return nextTask(scope && chapterOf(scope), { accepted: true }, labels, worker)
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
    description: 'What the app is waiting on from you, without the prompts: id, label, chapter, attempt, and the worker holding it.',
    input: z.object({}),
    kind: 'read',
    run: () => ({ requests: agentQueue.list() }),
  }),

  defineTool({
    name: 'stop_check',
    title: 'May the harness stop?',
    description:
      'For the harness’s Stop hook (type mcp_tool), not for calling yourself. Answers {"decision":"block"} with ' +
      'the reason while a run this session started (or a request it was given) still has model work ahead, or a series job it started is running, and {} ' +
      'otherwise. Every other session on the machine stops normally.',
    input: z.object({
      transcript_path: z.string().optional().describe('The stopping session’s transcript, filled in by the hook'),
    }),
    kind: 'read',
    run: ({ transcript_path }) => {
      // The hook runs in EVERY session of the harness, so block only the session that owns the work: its transcript
      // holds the run id it started, a task id, or a request id it was handed. No transcript (an old hook) = no block.
      const owned = [
        ...agentRuns()
          .filter((r) => modelWorkAhead({ seriesSlug: r.seriesSlug, chapterNumber: r.chapterNumber }))
          .map((r) => r.runId),
        ...runningTaskIds(),
        ...agentQueue.list().map((r) => r.id),
      ]
      // A series job this session started keeps it open while the job runs: the app has work between requests
      // (voice, video), and "no request yet" is not "done". Paused (castId/vision review), done and failed jobs release it.
      const jobs = transcriptJobs(
        transcript_path,
        listRunningSeriesJobs().map((j) => j.seriesSlug),
      )
      if (!jobs.length && !transcriptOwns(transcript_path, owned)) return {}
      if (!jobs.length && !modelWorkAhead()) return {}
      if (!stopBudget.allow(transcript_path ?? 'unknown')) return {}
      const runs = [
        ...jobs.map((j) => `series job ${j}`),
        ...agentRuns().map((r) => `${r.seriesSlug} #${r.chapterNumber} (${r.lastStage ?? 'starting'})`),
      ].join(', ')
      return {
        decision: 'block',
        reason:
          `Narrator still needs you${runs ? `: ${runs}` : ''}. Call next_request and answer what it hands you until a ` +
          'reply says done:true (if a subagent of yours is taking some kinds, pass the other kinds as labels, or wait ' +
          "for it to return). For a series job, read get_series_job and keep the chapters' workers going until it is done or " +
          'paused. If you cannot answer, call fail_request.',
      }
    },
  }),
]

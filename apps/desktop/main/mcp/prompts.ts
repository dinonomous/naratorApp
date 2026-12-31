import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { STAGE_ORDER } from '~/pipeline/types'
import { SHORT_RULES } from '~/features/shorts/edit'

/**
 * What the harness is told about this server on connect (server instructions), and the MCP prompts a
 * harness shows as slash commands (/mcp__narrator__<name> in Claude Code). The app owns this text, so the
 * app decides how a harness drives it.
 */

/** How a harness answers: serial by default; Claude Code may hand whole kinds of requests to subagents. */
const SERIAL =
  '- Answer each request yourself, in this conversation, one at a time. Never paste or describe a request to another agent: it would lose the images and the exact schema.'

const SUBAGENTS = [
  '- For a chapter run, hand vision to 2-3 parallel worker subagents (Sonnet-class at least, never Haiku): vision asks',
  '  every batch at once, and each worker takes its own. Give each worker the chapter and its own id ("vision-1",',
  '  "vision-2", ...): it calls next_request with labels ["vision"], chapter {slug, chapterNumber} and worker <its id>,',
  '  answers, and calls submit_response with the same labels and worker. A worker answers at most 3 requests, then returns',
  '  ONE word: "done" when a reply said done:true, else "more". On "more" spawn a fresh worker with the SAME id, labels and',
  '  chapter: it gets back the request the last one was handed. (A subagent re-reads its whole conversation every step, so a',
  '  long-lived worker pays again for every earlier image; short workers cost about half.)',
  '  Per request a worker uses as few steps as it can: fetch, look at the images, submit.',
  '  Never paste or describe a request to a subagent: it would lose the images and the exact schema.',
  '- While they work, take the other kinds yourself with labels ["narrate","tag","castResolve","summary"] on next_request',
  '  and submit_response. Never call next_request without labels while subagents hold a kind: a caller with no worker',
  '  id gets the oldest request, even one a worker is answering.',
  '- The first request start_chapter_run hands you is a vision one: leave it to the workers, one of which takes it.',
  '- Small runs (one intro, outro, thumbnail) are simpler answered yourself, one at a time.',
].join('\n')

/** The series job (plan 37 J3): the app starts chapters; the coordinator only spawns workers and reads the job. */
const JOB_SUBAGENTS = [
  'Series job (several chapters, a whole series): call start_series_job once. The app then starts every chapter itself, in order: you',
  'never call start_chapter_run for it, and you (the coordinator) answer no request yourself. Per chapter N, spawn:',
  '  - 2-3 vision workers (labels ["vision"], chapter {slug, chapterNumber: N}, worker "vision-1", ... as above), and',
  '  - ONE chapter worker with labels ["chapterKind","faceCheck","frameCheck","narrate","tag","castResolve","summary"], chapter N,',
  '    worker "chapter-N" (the check kinds come only when the job asks for them; the worker answers whatever comes).',
  'Each worker calls next_request / submit_response with its labels, chapter and worker id, answers at most 3 requests and returns',
  '"done" (a reply said done:true for its chapter) or "more"; on "more" spawn a fresh worker with the same id, labels and chapter, as above.',
  "Subagents cannot spawn subagents, so you spawn them all. Spawn a chapter's workers once get_series_job shows",
  "that chapter as its step (chunk, classify or run; a worker spawned earlier hears done at once); the next chapter's workers may start while the previous one",
  "still voices and renders. Between chapters call get_series_job and spawn the next chapter's workers when its step moves on.",
  'The first reply of start_series_job may carry a request: leave it to the workers.',
  'When get_series_job shows step kind "range" (target range, after the last chapter), answer its requests yourself, one at a time:',
  '  labels ["intro","outro","thumbnail:hook","thumbnail:prompt","thumbnail:review"], no chapter, until the job is done.',
  'When get_series_job says state paused, pausedReason starting "castId review" or "vision review": tell the user the chapter waits for that review, and stop',
  '(a paused job does not hold your turn); only if the user already told you to continue past reviews, call resume_series_job and spawn',
  "that chapter's workers again. Any other pausedReason (sign-in needed, ...) or state failed: tell the user the reason and stop.",
].join('\n')

const JOB_SERIAL =
  'Series job (several chapters): call start_series_job once; the app starts every chapter itself, so never call start_chapter_run for it. ' +
  'Answer each request yourself, as above. A done:true between chapters only means no chapter is running at that moment: call ' +
  'get_series_job, and while its state is running call next_request again. On state paused with pausedReason starting "castId review" or "vision review" tell the ' +
  'user the chapter waits for that review and stop, unless they told you to continue past reviews (then call resume_series_job). ' +
  'On state failed, tell the user the reason.'

const instructions = (
  answering: string,
  seriesJob: string,
) => `Narrator turns manhwa/webtoon chapters into narrated recap videos. This server lets you read the app's state, change it the way its own editor does, and run its pipeline with YOU as the model.

How a run works: an action (start_chapter_run, generate_intro, generate_outro, generate_thumbnail) starts the app's own pipeline, and its reply hands you the first model request. Answer it and call submit_response: the reply to an accepted answer hands you the NEXT request. Keep going, answer by answer, until a reply says done:true; then the app finishes the rest (voice, video) by itself and you report to the user. A reply with none:true means the app is still working towards the next request: call next_request, which waits for it. The app checks every answer with the same schema and checks it uses for its own models; on REJECTED_OUTPUT fix the listed errors and submit the same id again.

Rules:
- Check state before acting (get_app_status, get_chapter_status). Never start a run on a chapter that is running. A reviewStop (castId or vision) is only where the last run ended: when the user asks for the run, start it.
${answering}
- ${seriesJob}
- Do not stop to report between requests: the app cannot wake you. Stop only on done:true.
- A request waits until it is answered; nothing times out. If you stopped mid-run, or lost a request, call next_request: it hands back the oldest waiting request, including one you were given before. Never cancel and restart a run to get unstuck: that throws away every answer so far.
- waitingOnYou (in get_app_status and get_chapter_status) lists requests the app is blocked on. Non-empty means the run is waiting for you, not running: call next_request.
- stopHook (in get_app_status and start_chapter_run) is Narrator's optional Stop hook, a safety net that keeps your turn open while a run needs you. When its advice is not null, pass that advice to the user once; carry on either way.
- Answer as the model the prompt addresses: follow its format, language and voice. Do not add commentary to the output.
- If you cannot answer (refusal, out of usage), call fail_request with the reason; never leave it hanging.
- You only change the app through these tools. Never edit its database or files.
- Several chapters asked for without a series job: they run in order, because each one's names and story memory come from the one before. Start the next one as soon as a reply for the current one says done:true (not before): the app voices and renders the finished chapter while you answer the next.
- merge_cast_members cannot be undone: ask the user first.
- Tell the user when a step bills their OpenRouter key (the thumbnail picture).`

/** The server instructions for this harness (from its User-Agent / Connect header). Codex, OpenCode and unknown harnesses stay serial. */
export const instructionsFor = (harness: string): string =>
  harness === 'claude-code' ? instructions(SUBAGENTS, JOB_SUBAGENTS) : instructions(SERIAL, JOB_SERIAL)

const WORK_LOOP =
  'Its reply hands you the first request: answer it yourself and call submit_response with its id; the reply to an ' +
  'accepted answer hands you the next one. On REJECTED_OUTPUT fix the errors and resubmit the same id; on none:true ' +
  'call next_request. Do not stop between requests. Stop when a reply says done:true, then check the status tool ' +
  'named above and report to the user.'

const say = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] })

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    'work',
    {
      title: 'Answer waiting requests',
      description: "Pick up the app's waiting model requests and answer them until none are left",
      argsSchema: z.object({ labels: z.string().optional().describe('Comma-separated kinds to take, e.g. "narrate"') }),
    },
    ({ labels }) => {
      const kinds = (labels ?? '')
        .split(',')
        .map((l) => l.trim())
        .filter(Boolean)
      const labelArg = kinds.length ? ` with labels ${JSON.stringify(kinds)}` : ''
      const submitNote = kinds.length ? ` Pass the same labels to submit_response.` : ''
      return say(
        `Answer the Narrator app's waiting model requests${kinds.length ? ` of kind ${kinds.join(', ')}` : ''}. Start with get_app_status, then call next_request${labelArg}. ` +
          WORK_LOOP.replace('the status tool named above', 'get_app_status') +
          submitNote,
      )
    },
  )

  server.registerPrompt(
    'status',
    {
      title: 'What state is my library in?',
      description: 'Summarise what is done, running and waiting on a person',
      argsSchema: z.object({ slug: z.string().optional().describe('One series; all when omitted') }),
    },
    ({ slug }) =>
      say(
        `Report on the Narrator app${slug ? ` for series ${slug}` : ''}: call get_app_status, then ${slug ? `list_chapters for ${slug}` : 'list_series and list_chapters for each series'}. ` +
          'Summarise briefly: what is finished, what is running, what failed (list_recent_jobs for errors) and what waits on the user (castId/vision review). Do not start anything.',
      ),
  )

  server.registerPrompt(
    'narrate_chapter',
    {
      title: 'Narrate a chapter',
      description: "Run one chapter's pipeline with this harness as the model",
      argsSchema: z.object({
        slug: z.string().describe('Series slug'),
        chapterNumber: z.string().describe('Chapter number'),
        fromStage: z.enum(STAGE_ORDER).optional().describe('Redo from this stage'),
      }),
    },
    ({ slug, chapterNumber, fromStage }) =>
      say(
        `Run chapter ${chapterNumber} of ${slug} in the Narrator app. First call get_chapter_status: if it is running, ` +
          'tell the user and stop. A reviewStop (castId or vision) is not a block: the user asking for ' +
          'the run is the sign-off. Otherwise call start_chapter_run' +
          `${fromStage ? ` with fromStage "${fromStage}"` : ''}. ` +
          WORK_LOOP.replace('the status tool named above', 'get_chapter_status'),
      ),
  )

  for (const [name, tool, what] of [
    ['make_intro', 'generate_intro', 'cold-open intro script'],
    ['make_outro', 'generate_outro', 'end-credits line'],
  ] as const) {
    server.registerPrompt(
      name,
      {
        title: `Write a range's ${what}`,
        description: `Write a chapter range's ${what} with this harness as the model`,
        argsSchema: z.object({
          rangeId: z.string().describe('Range id (list_ranges)'),
          direction: z.string().optional().describe('What it should do'),
        }),
      },
      ({ rangeId, direction }) =>
        say(
          `Write the ${what} for range ${rangeId} in the Narrator app: call ${tool} with rangeId ${rangeId}` +
            `${direction ? ` and direction ${JSON.stringify(direction)}` : ''}, keep its taskId. ` +
            WORK_LOOP.replace('the status tool named above', 'get_task') +
            ' Show the user the result from get_task.',
        ),
    )
  }

  server.registerPrompt(
    'write_short',
    {
      title: 'Write a short',
      description: 'Write, save and render a 9:16 recap short for a series, with this harness as the writer (no paid model call)',
      argsSchema: z.object({
        slug: z.string().describe('Series slug'),
        direction: z.string().optional().describe('What it should be about or feel like'),
      }),
    },
    ({ slug, direction }) =>
      say(
        `Make a short for ${slug} in the Narrator app${direction ? `, steered by: ${direction}` : ''}. ` +
          `Call get_short_brief with series ${slug}${direction ? ` and that direction` : ''}, pick the chapters, then call it again with chapters for the panel list. ` +
          'Write the short yourself, call create_short, then update_short with the script. If update_short answers REJECTED_OUTPUT, fix every listed problem and send the whole script again. ' +
          'When it saves, call render_short and poll get_short until status is rendered or failed; then tell the user the file paths and the postCopy. Do not start a render before the script saves.\n\n' +
          SHORT_RULES,
      ),
  )
}

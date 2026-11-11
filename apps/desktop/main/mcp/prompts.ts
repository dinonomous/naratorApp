import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { STAGE_ORDER } from '~/pipeline/types'
import { SHORT_RULES } from '~/features/shorts/edit'

/**
 * What the harness is told about this server on connect (server instructions), and the MCP prompts a
 * harness shows as slash commands (/mcp__narrator__<name> in Claude Code). The app owns this text, so the
 * app decides how a harness drives it.
 */

export const INSTRUCTIONS = `Narrator turns manhwa/webtoon chapters into narrated recap videos. This server lets you read the app's state, change it the way its own editor does, and run its pipeline with YOU as the model.

How a run works: an action (start_chapter_run, generate_intro, generate_outro, generate_thumbnail, answer_tags) starts the app's own pipeline, and its reply hands you the first model request. Answer it and call submit_response: the reply to an accepted answer hands you the NEXT request. Keep going, answer by answer, until a reply says done:true; then the app finishes the rest (voice, video) by itself and you report to the user. A reply with none:true means the app is still working towards the next request: call next_request, which waits for it. The app checks every answer with the same schema and checks it uses for its own models; on REJECTED_OUTPUT fix the listed errors and submit the same id again.

Rules:
- Check state before acting (get_app_status, get_chapter_status). Never start a run on a chapter that is running or has open name questions. A castId reviewStop is only where the last run ended: when the user asks for the run, start it.
- Answer each request yourself, in this conversation, one at a time. Do not use subagents for runs: requests go to this conversation, and a handed-off request loses its images and schema.
- Do not stop to report between requests: the app cannot wake you. Stop only on done:true.
- A request waits until it is answered; nothing times out. If you stopped mid-run, or lost a request, call next_request: it hands back the oldest waiting request, including one you were given before. Never cancel and restart a run to get unstuck: that throws away every answer so far.
- waitingOnYou (in get_app_status and get_chapter_status) lists requests the app is blocked on. Non-empty means the run is waiting for you, not running: call next_request.
- stopHook (in get_app_status and start_chapter_run) is Narrator's optional Stop hook, a safety net that keeps your turn open while a run needs you. When its advice is not null, pass that advice to the user once; carry on either way.
- Answer as the model the prompt addresses: follow its format, language and voice. Do not add commentary to the output.
- If you cannot answer (refusal, out of usage), call fail_request with the reason; never leave it hanging.
- You only change the app through these tools. Never edit its database or files.
- merge_cast_members cannot be undone: ask the user first.
- Tell the user when a step bills their OpenRouter key (the thumbnail picture).`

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
    ({ labels }) =>
      say(
        `Answer the Narrator app's waiting model requests${labels ? ` of kind ${labels}` : ''}. Start with get_app_status, then call next_request. ` +
          WORK_LOOP.replace('the status tool named above', 'get_app_status'),
      ),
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
          'Summarise briefly: what is finished, what is running, what failed (list_recent_jobs for errors) and what waits on the user (castId review, name questions). Do not start anything.',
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
        `Run chapter ${chapterNumber} of ${slug} in the Narrator app. First call get_chapter_status: if it is running, or paused for ` +
          'name-questions, tell the user what it needs and stop. A castId reviewStop is not a block: the user asking for ' +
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

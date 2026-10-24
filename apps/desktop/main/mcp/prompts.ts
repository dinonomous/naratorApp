import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { STAGE_ORDER } from '~/pipeline/types'

/**
 * What the harness is told about this server on connect (server instructions), and the MCP prompts a
 * harness shows as slash commands (/mcp__narrator__<name> in Claude Code). The app owns this text, so the
 * app decides how a harness drives it.
 */

export const INSTRUCTIONS = `Narrator turns manhwa/webtoon chapters into narrated recap videos. This server lets you read the app's state, change it the way its own editor does, and run its pipeline with YOU as the model.

How a run works: an action (start_chapter_run, generate_intro, generate_outro, generate_thumbnail, answer_tags) starts the app's own pipeline and returns at once. Every model call in that work comes to you as a request: loop next_request → answer → submit_response until next_request says nothing is left and get_chapter_status / get_task show the work finished. The app checks every answer with the same schema and checks it uses for its own models; on REJECTED_OUTPUT fix the listed errors and submit the same id again.

Rules:
- Check state before acting (get_app_status, get_chapter_status). Never start a run on a chapter that is running or paused for a person.
- Answer each request in a fresh subagent when you can (it carries a full prompt and often images), and keep your own context for the user.
- Answer as the model the prompt addresses: follow its format, language and voice. Do not add commentary to the output.
- A request nobody takes for 5 minutes fails its stage. Before a long conversation with the user mid-run, call hold_run.
- If you cannot answer (refusal, out of usage), call fail_request with the reason; never leave it hanging.
- You only change the app through these tools. Never edit its database or files.
- merge_cast_members cannot be undone: ask the user first.
- Tell the user when a step bills their OpenRouter key (the thumbnail picture).`

const WORK_LOOP =
  'Then loop: call next_request (waitSeconds 25). For each request, answer it in a fresh subagent (give the ' +
  'subagent the whole request: header, prompt text and images) and submit_response with its answer; on ' +
  'REJECTED_OUTPUT fix the errors and resubmit the same id. When next_request returns none, check the status ' +
  'tool named above; stop when the work is done, failed, or paused for a person, and report to the user.'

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
        `Answer the Narrator app's waiting model requests${labels ? ` of kind ${labels}` : ''}. Start with list_requests and get_app_status. ` +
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
          'castId-review or name-questions, tell the user what it needs and stop. Otherwise call start_chapter_run' +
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
}

# 30 — Codex runs that cannot get stuck

**Built and tested 2026-11-01** (uncommitted). Result below.

Follows [27](27-agent-workers.md). Chained tasks work (2026-11-01: Codex answered 11 vision batches in a row, ~35 s
each, zero rejections). What broke the run was the machinery around them.

## What happened (2026-11-01, Raising Villains ch31, main.log + Codex's rollout log)

1. After the 11th answer, the reply handed Codex batch 12. Codex called `hold_run` and ended its turn. `hold_run`
   also switched the Stop hook off, so nothing kept the turn open.
2. "continue": `next_request` said "between model calls". Batch 12 was on a 10-minute lease **to Codex itself**, and
   the queue hands out nothing while anything is leased. The request it had lost could not be fetched again.
3. Codex cancelled, 5 s before the lease would have run out, throwing away 11 finished batches. Twice.
4. It told the user "running normally, 20/95" while nothing ran: no status said a request was waiting on it.
5. Asked for subagents, it used them to re-read panels: the queue gives requests to the conversation, not to them.

Leases, `hold_run` and the 5-minute idle timeout were each added to patch a stall, and together they made one.

## Design: a request waits until it is answered

- **No leases, no hold, no idle timeout.** `next_request` always hands out the oldest unanswered request (of that
  chapter / label). Asking twice returns the same request; a harness that lost one gets it back by asking.
- A request ends only when it is answered, declined (`fail_request`), the run is cancelled, or the app quits.
  A harness that goes away leaves the run waiting, visibly (below); "continue" in the harness picks it up, Stop in
  the app ends it. Nothing times out behind the user's back.
- Answering a request that is already answered (two answers to one request) is refused with "call next_request".
  Requests are answered one at a time in the conversation; subagents are not supported.
- **Status says what is waiting.** `get_app_status` and `get_chapter_status` carry `waitingOnYou` (label, seconds
  waiting) and, when non-empty, `next: "call next_request"`. A stalled run can no longer read as "running".
- The Stop hook stays optional and unchanged except that nothing switches it off any more.

## Files

| Change | Where |
|---|---|
| Queue: drop lease/hold/idle/touch/sweep; `next()` = oldest match, waits up to `waitMs` | `main/shared/llm/agentQueue.ts` |
| Tools: use `next()`, drop `hold_run`, stop_check without the hold | `main/mcp/tools/queue.ts` |
| `waitingOnYou` in both status tools | `main/mcp/tools/state.ts` |
| No contact tracking | `main/mcp/server.ts` |
| Instructions: no hold_run/5-minute rule; "stopped mid-run? call next_request"; no subagents | `main/mcp/prompts.ts` |
| Pin the new behaviour | `tools/checks/agentQueue.check.ts` |

## Test (live, with the real Codex CLI)

1. `codex exec`: run chapter 31 from vision; **kill Codex** after it has answered a few batches.
2. A second `codex exec` that only says "continue the Narrator run": it must get the waiting request back from
   `next_request` and finish vision and narration with no cancel and no restart.
3. Pass = the run reaches done:true / the app's own stages; every request answered once; no stage fails.

## Result (2026-11-01 22:47–23:15, bundled Codex 0.159.2, `codex exec`, ch31 of Raising Villains)

| Step | What happened |
|---|---|
| Phase 1 | Codex started the run and answered 4 vision batches (each after viewing its 6–7 panel images). Then it was **killed**. |
| Waiting | The run stayed at 38/95 with `waitingOnYou` listing 4 vision requests. Nothing failed or timed out. |
| Phase 2 | A **new** Codex session, told only "a Narrator run is waiting on you: continue it", got the oldest waiting batch from `next_request` and finished vision (0/95 panels failed), narration (5 batches + tag attribution), castResolve and both summaries, then stopped on done:true. |
| One duplicate | It answered one batch twice; the second was refused with "already answered … call next_request" and it carried on. |
| App | tts, clean and video ran by themselves: `DONE 1668s ran=[vision,narration,tts,clean,video]`, nothing waiting, no open questions. |

Checks: `pnpm typecheck`, `pnpm check` (agentQueue.check rewritten: same request until answered, oldest first, no
timeout, duplicate answer refused), prettier.

Codex in code mode calls a tool from a small script and sees only what the script prints, so it fetches a request
2–6 times (look at the shape, then print the images). Correct, just wordy: phase 2 used 11.5M input tokens, 98%
cached. Not changed here.

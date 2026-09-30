---
name: delegate-stage
description: Run large multi-part work as staged delegation — a plan split into stages, each built by the `stage-implementer` agent (Sonnet) and verified by you before the next starts. Use when the user asks for Sonnet/agents to implement, or a plan has several independent parts (api, web, desktop, infra).
---

# Staged delegation: Sonnet builds, you verify

This workflow built the whole auth stack (`apps/api`, `apps/web`, `features/account`, `infra/`).
The verifying pass caught **more real bugs than the tests did**, so it isn't a formality.

## 1. Split
- One stage = one area that can be checked on its own. Order the stages by dependency, e.g. the API
  contract before the clients that call it.
- **Run the stages in sequence, not in parallel.** Every `pnpm add` rewrites the root lockfile, and
  desktop stages need the user's dev app stopped. A stage that touches nothing shared (for example
  `infra/` alone) may run alongside another.
- Put the stage table (scope, and what "done" means as runnable checks) in the plan file.

## 2. Brief (`Agent` with `subagent_type: stage-implementer`)
The agent already knows the hard rules. The brief only adds:
- the plan path and the exact stage scope, **naming what is NOT in scope**;
- the files to read, with the contract facts the stage depends on;
- the library facts that must be checked against the installed version (list them; "resolve and report");
- the tests that must exist, especially any that must **fail before the fix and pass after**;
- a report length limit.

## 3. Verify (never skip; never trust the report)
1. Rerun every check yourself (see the table in the agent file) and compare the counts.
2. Read the security- and money-critical code in full, not the diff summary: auth, tokens, gates,
   the mapping of what leaves the machine, anything that spends quota.
3. Look for the gaps tests can't see. These all surfaced in review, not in tests:
   - **Tests that mint their own tokens never create real rows.** FK cascades and ban revocation
     broke only with real OAuth tokens. Always have one test run the real flow end to end.
   - **A test key that always passes hides single-use bugs.** Turnstile's always-pass key hid a
     reused token.
   - **A gate on the entry point you were told about misses the others.** Put the check where every
     path meets (the paid-call gate lives in `getApiKey()`).
   - **A guard that is right at startup can be wrong mid-run.** An `offline` blip must not kill
     a running stage.
   - **Duplicated event handlers.** Two `before-quit` handlers plus a re-quit destroyed the pools twice.
   - **Config that works locally and fails in CI or prod.** Gitignored `.dev.vars`, a missing
     `--env production`, an HCP variable that can't prompt.
   - **Infra scope on a shared zone.** Nothing zone-wide on `dineshwar.me`, ever.
   - **Tools run from a different directory than you assume.** Vercel's Ignored Build Step runs inside
     `root_directory`, so repo-root paths matched nothing and every build was skipped. HCP's CLI upload with a
     `working-directory` packs the whole repo (models, node_modules) and got OOM-killed.
   - **Local vs CI state.** The e2e rate-limit wait keyed on `127.0.0.1`, but CI connects as `::1`. Local D1
     also keeps rate-limit rows between runs. So "passes here" and "passes in CI" failed for opposite reasons.
   - **A dependency check can't tell you a deploy worked.** Hit the live URLs (`/health`, the JWKS, a 401 on a
     guarded route, every web page) after each deploy.
4. Fix small things yourself. Send bigger ones back to the SAME agent with `SendMessage` (it keeps
   its context), each with a test that fails before the fix.
5. Run `ponytail:ponytail-review` on the stage and apply the cuts before moving on.
6. Tell the user in a few lines what passed, what you changed, and what's left. Update the project
   memory file for the work stream.

## Working alongside other sessions
The user often runs several Claude sessions on this repo at once (for example the homepage work next to the
backend work).
- **Find them** with `ListAgents` and message them with `SendMessage`: say which files you're about to touch,
  and ask before committing their work.
- **Commit by feature only where the files allow it.** When two features share files (schema.ts,
  wrangler.toml, INFRA.md), one combined commit is honest. Leave out whatever the other session marks
  unfinished, and run the checks on exactly the tree you commit (a `git worktree` of HEAD) before pushing.

## What the agent can't do in auto mode
`gh secret set`, GitHub environment rules and `terraform apply` are blocked for the agent. Hand the user the
exact command (the bash-parse `.env` form) and verify the result afterwards.

## Resuming
- An agent cut off by a session end can be resumed with `SendMessage` to its id. First check the
  tree: a half-written stage can leave apps red, or leave `node_modules` missing (run
  `pnpm install` at the root).
- The project memory file lists done, left, and open items. Read it before re-planning.

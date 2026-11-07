# 26 — Speaker labelling by a harness

A connected harness (Codex, Claude Code) proposes who speaks each bubble, to save the user hand-labelling time for
the speaker model (docs/training/speaker-model.md). Measure first; build the rest only if it beats the free guess.

## Why proposals, not labels

`speaker_labels` is training data and the held-out benchmark. Agent labels written straight into it would teach the
model the agent's mistakes, and the benchmark would then measure agreement with the agent. So a harness writes
**proposals**, and only a person's accept turns one into a label. Held-out test chapters stay person-only.

## Built (stage 1: read + measure)

| Piece | Where |
|---|---|
| `get_panel_speakers` (MCP, read, dev only): numbered boxes F#/B#/T# in 0-1000 coords, the rules, the panel as a plain picture (tails visible) and a marked one (boxes + a 0-1000 ruler). Long side ≤ 1600 px | `main/mcp/tools/speakers.ts` |
| `propose_speakers` (MCP, write, dev only): refs, not pixels; drawn boxes NB#/NF# in 0-1000. Strict: every B# answered (a face, offscreen, narration or "unsure"), refs exist, narration never a thought, drawn boxes in bounds, not tiny, not a duplicate. Every error returned at once. Appends to `userData/speaker-proposals.jsonl`, never the DB | same |
| `panelRefs`, `checkProposal`, `scoreLabel`, `baselineCorrect` (pure) | `main/features/labelling/speakers.ts`, pinned by `tools/checks/speakers.check.ts` |
| `pnpm eval:speaker-agent list [N]` / `pnpm eval:speaker-agent [file]`: picks hand-labelled panels (multi-face first, round-robin across series); scores the latest proposal per panel against `speaker_labels` from a copy of app.db, next to the nearest-face guess on the same bubbles | `tools/evals/speaker-agent.ts` |

Rules the harness is given (in the tool): the tail decides, nearness is not evidence; offscreen when the tail leaves
the panel; draw a visible but undetected speaker's face; thought = cloud/circle trail; narration = caption/system
box, never a thought; joined bubbles share a speaker; "unsure" beats a wrong label.

## Measurement (2026-10-28)

40 hand-labelled panels, multi-face first, round-robin over Lore Olympus, Morgana and Oz, The Mafia Nanny,
Raising Villains. One fresh `codex exec` per panel (bundled CLI 0.159.2, model gpt-5.x), 4 at a time: 40 panels in
about 5 minutes, **~24k tokens per panel**. 8 of 40 runs never found the narrator tools (a code-mode tool-discovery
flake, no connection error), so 32 panels / 53 labels were scored. Small sample: read as direction, not a verdict.

| The person's label | n | Codex right | nearest-face guess right |
|---|---|---|---|
| a face the detector found | 39 | **30 (77%)** | 20 (51%) |
| a face the person drew (not detected) | 7 | 2 | 0 |
| offscreen | 7 | **0** | 1 |
| all | 53 | 32 of 49 answered (65%), 4 unsure | 21 (40%) |

- Thought vs speech agreed on 92% of matched bubbles.
- Boxes Codex drew: 10 faces, only 20% overlap the person's box (mean IoU 0.23). Example: Lore Olympus ch2 panel
  10, the tail points at silhouettes in a window; Codex drew a face for one, but its box landed at the top of the
  picture. **Drawn boxes are not usable.**
- It never answers "offscreen": every such bubble went to a visible face or a drawn one. Part of this is convention
  (the person labels a tiny silhouette as offscreen), which the rules do not state yet.

**Verdict:** below the 90% gate, so no automatic labels. But on bubbles whose speaker has a detected face it is
right 77% of the time against the editor's current pre-fill (nearest face) at 51%: as a **pre-fill for review** it
roughly halves the corrections on hard panels. Drawing stays a person's job.

## Next

Gate for automatic labels (not met): about 90% on answered bubbles. What the numbers do support is a review pre-fill,
so the next steps are:

0. A second measurement round, same 40 panels: state the offscreen convention in the rules (a speaker with no
   detected face, or only a tiny silhouette, is offscreen), drop drawing from the prompt, and name the tools so the
   discovery flake stops. Compare against this round.

1. Proposals into the DB: a `source` ('person' | 'agent') on `speaker_labels`, agent rows unconfirmed until a person
   accepts them; the training export reads confirmed rows only.
2. Review in the Cast ID "Label speakers" view: agent proposals pre-filled instead of the nearest-face guess, accept-all per panel, edit as today.
3. A bubble `kind` column (speech / thought / shout / narration / system), which the speaker model's bubble-kind head
   needs anyway.
4. Run it chapter-wide over MCP (plan 27: one request at a time, Stop hook).

# Desktop local resource control

Implement the November 14 GPU/resource audit in the existing worker, session, and feature structure.
Do not change model quality, provider defaults, or encoder defaults without measured parity and throughput evidence.

| Stage | Scope | Completion check |
|---|---|---|
| 1 | Forced CPU recovery, session release, cancellation while waiting | Session and inference queue assert checks |
| 2 | Correct output encoder threads; bound preparation across chapters/shorts/intros | Real FFmpeg thread diagnostic and admission checks |
| 3 | Mode-aware TTS and CPU threads, GPU yielding between passes, cleaning deduplication/cancellation | Resource budget, cancellation, recovery, cleaning checks |
| 4 | Repeatable provider/FFmpeg benchmarks and hardware validation runbook | CLI self-check, fixture validation, local FFmpeg smoke |
| 5 | Independent code review, documentation and full desktop checks | typecheck, lint, check; packaged smoke if environment supports it |

Stages touching runtime contracts are implemented and reviewed sequentially. Independent benchmark tooling can run alongside them.
No paid model calls, downloads, deployment, training, or unrelated dirty-tree cleanup.

## Validation limits

Hardware defaults remain conservative until tested on NVIDIA, AMD/Intel integrated graphics, Apple Silicon, and CPU-only machines.
Native inference is cooperative: cancellation prevents the next pass; it cannot preempt an active native call.
GPU rendering/compositing and graph capture are separate experiments after profiling, not prerequisites for reliable resource control.

## Implemented and reviewed

- Forced CPU recovery bypasses provider overrides, releases replaced sessions and retains failure diagnostics.
- Shared admission bounds FFmpeg processes, full clip preparation and Kokoro synthesis. Parallel clip errors drain
  active work before cleanup/retry; killed FFmpeg children retain their admission until close.
- Worker task controls carry current CPU budgets and shared cancellation. Every actual GPU pass yields; CPU passes
  do not. Cold sessions use the task budget directly, avoiding a second load after idle or mode changes.
- Cleaning deduplicates the full cache identity with independent caller cancellation. Kokoro returns typed samples
  directly. Settings report effective worker limits and explain when mode changes apply.
- Existing provider/encoder defaults remain unchanged pending per-platform comparisons. See the
  [benchmark runbook](../../desktop/performance-benchmarks.md) for commands and local measurements.

## Verification on 2026-11-14

Desktop typecheck, renderer lint, and production renderer/main/worker compilation passed. All 88 runnable desktop
assert scripts passed, plus the TTS punctuation check and benchmark CLI self-check. Three scripts
(`modelDownload`, `pkce`, `sourcesHttp`) cannot bind localhost in this sandbox (`listen EPERM`); the full `pnpm check`
command therefore stops at the first one. Remaining scripts were run individually to completion.

Built worker bundles were exercised under plain Node with local real models: panel detection at one/two threads,
repeat warm reuse, shared Stop; Kokoro synthesis returning Float32Array at 24 kHz; int8 alignment returning scores.
These are integration smoke checks, not comprehensive output-quality or GPU benchmarks.

`pnpm smoke` compiled successfully but packaging could not download from GitHub (`EAI_AGAIN`). Retrying with the
installed Electron distribution reached dependency collection and failed (`No JSON content found in output`).
Packaged startup, cross-vendor GPUs, full-app IPC latency and memory peaks remain unverified. Native inference cannot
be preempted; reduced modes do not evict already-idle sessions before their existing 60-second retirement.

### Retry and independent review

The retry reproduced both packaging limits: the normal builder cannot resolve `github.com`; using
`--config.electronDist=node_modules/electron/dist` avoids that download but still produces an empty dependency
collector result. A direct diagnostic of the same `pnpm list --prod --json --depth Infinity --silent --loglevel=error`
command produced 203,338 bytes when redirected to a file, versus zero bytes when launched with Node's piped stdout
in this sandbox. No packaging configuration or dependency changes were made to work around that environment behavior.

Desktop typecheck, lint, all 88 runnable assert scripts, TTS punctuation and the benchmark self-check passed again;
the same three localhost-dependent scripts remain blocked. An independent agent reviewed session recovery, worker
budgets, inference admission, cancellation and shared cleaning without finding an additional defect. Rendering
admission, output thread flags and failure cleanup were also reviewed. Packaged smoke must still run in an environment
with working subprocess output and localhost access before release.

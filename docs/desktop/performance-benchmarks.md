# Local resource benchmarks

This runbook compares execution providers and FFmpeg concurrency before changing desktop defaults. It separates
raw inference from the full application: a fast model pass alone does not establish a fast, responsive stage.

| Key file | Role |
|---|---|
| `apps/desktop/tools/evals/resource-bench.mjs` | Local ONNX provider comparison and FFmpeg animation proxy |
| `apps/desktop/main/shared/settings/performance.ts` | Shipped performance policy |
| `apps/desktop/main/ml/workerPool.ts` | Session ownership, worker limits and admission |
| `apps/desktop/main/ml/session.ts` | Provider selection and failure recovery |
| `apps/desktop/main/features/video/videoRender.ts` | Actual two-layer animation and encoding |

Run commands below from `apps/desktop`. No downloads, paid calls, training, live database writes or runtime-setting
changes are performed by this benchmark. Use existing local plain model files and representative input tensors.
Keep measurements outside tracked source, for example under `/tmp/narator-bench/`.

## Provider comparison

```bash
node tools/evals/resource-bench.mjs --help
node tools/evals/resource-bench.mjs --self-check
node tools/evals/resource-bench.mjs onnx resources/models/frame_detector.onnx /tmp/narator-bench/frame-feeds.json cpu,webgpu 5 2 > /tmp/narator-bench/frame-results.json
```

Arguments are model path, tensor manifest, comma-separated providers, warm repetitions and intra-op threads.
CPU always runs first as the reference. Each requested provider runs in a fresh process with no managed fallback,
so a failed provider is reported instead of being silently timed as CPU recovery. A CPU-reference failure aborts.
The ten-minute timeout is per provider, including load and all repetitions.

The manifest supplies the exact named inputs, shape and type from a representative call:

```json
{
  "images": { "type": "float32", "dims": [1, 3, 960, 640], "file": "frame-input.bin" }
}
```

Files contain contiguous native-endian typed-array bytes; paths resolve relative to the manifest. Supported inputs
are float32, int32 and int64. Use the model's real input name, not the illustrative `images`. Export the
`Tensor.data` bytes immediately before `session.run(feeds)` in a local eval/debugging session. Use the shared
preprocessing functions listed below rather than approximating their resize, channel order or normalization.
The manifest and every input binary are hashed in the report, as is the model.

| Model | Representative inputs / existing code to reuse | End-to-end check beyond raw output comparison |
|---|---|---|
| Panel detector | `ml/panelDetect.ts`, `shared/media/rawImage.ts` (`yoloxTensor`); real chapter windows | `pnpm eval:panel-parity`, `pnpm eval:chunk`; decoded boxes and chapter boundary behavior |
| Framer | Same YOLOX path; `core/config.ts` frame input size; wide and tall panels | Frames tab Auto-frame; inspect resulting crops |
| Facebubble | `ml/facebubble.ts`; square-normalized panel inputs | `pnpm eval:facebubble-parity`; labels, boxes and retained faces |
| CLIP | `ml/clipPreprocess.ts`, `ml/workers/clip.worker.ts`; batches of 1 and 8 real face crops | `pnpm bench:embed` on frozen fixtures; nearest-match ranking |
| OCR detector | `ml/ppocr.ts` (`textProbability`); several real panel sizes padded to multiples of 32 | Mask coverage and text-only panel reading |
| OCR recognizer | `ml/ppocr.ts` (`runLine`); narrow and wide real text lines | Exact decoded text and confidence, not just tensor error |
| LaMa | `ml/lamaInpaint.ts`, `ml/workers/cleaning.worker.ts`; image and nonempty mask at exported dimensions | Inspect full cleaned frames, including overlapping windows and faces |
| Kokoro | `ml/workers/kokoro.worker.ts`; actual tokens, blended style and speed; short/medium/long text | Listen to audio and compare duration; `pnpm eval:align-timing` requires its documented fixture/model setup |
| Aligner | `ml/workers/align.worker.ts`; log-mel `features` for real narrated audio | `pnpm eval:align-timing`; word boundaries and caption results |

The report includes session load, first pass, individual warm timings, output shapes and maximum/RMS numeric error
against CPU. No universal error tolerance is imposed: accept a provider only after the relevant downstream check.
Output comparison supports float32, float64, int32 and int64 within JavaScript's exact integer range; non-finite
outputs and unsupported types fail explicitly. The final run's outputs are compared, so also repeat the benchmark
for stability. Warm repetitions use one fixture: include multiple content examples and variable shapes in separate runs.

`requestedProvider` is deliberately named: ONNX Runtime may partition unsupported nodes onto CPU even when a GPU
provider was requested. Inspect runtime profiling/logs for node placement before claiming complete GPU execution.
The benchmark calls the installed native runtime directly; browser graph-capture recipes are not enabled here.

Peak RSS is the ONNX child's whole-process high-water mark, including input loading, runtime and comparison-output
serialization; current RSS is sampled after serialization and before session release. It is **not** model-only RAM
or VRAM. Device allocations and driver memory need OS/vendor tools. Model hashes do not cover external-data shards:
record their hashes separately when benchmarking an external-data model.

## FFmpeg concurrency

```bash
node tools/evals/resource-bench.mjs ffmpeg /tmp/narator-bench/panel.png 1,2,4,8 16 5 > /tmp/narator-bench/ffmpeg-results.json
```

Arguments are an existing image, concurrent-process counts, total clips and integer seconds per clip. This prepares an uncompressed TIFF background and foreground once, then uses
1080p24 per-frame Lanczos zoom and overlay, libx264 veryfast/CRF 22 and explicit **output** `-threads:v 1`, plus single-threaded filters.
It reports layer-preparation time separately from each render cap and hashes the image. Temporary videos are removed. `FFMPEG_PATH` selects the binary.
A cap above the clip count cannot exercise that many processes. Repeat the sweep to account for thermal/cache effects.

This is a fixed benchmark scene with an 8% zoom over the clip, **not** the complete production render: it excludes
shadow preparation, narration, transitions and watermark. The expensive `scale=eval=frame` and overlay operations
match the production approach. Measure actual chapter exports
too; retain the same source chapter, mode, resolution, effects, cleaning cache state, watermark and output settings.
Record render wall time and peak application plus FFmpeg-child RAM using system tools: parent RSS does not include
child processes. Compare hardware encoders only at visually acceptable quality, recording build, driver, preset,
rate-control settings and actual successful initialization. Equal CRF/CQ numbers do not imply equal quality.

## Application acceptance workload

On a throwaway project or a copy of the development database:

1. Run each stage in Quiet, Balanced and Fast, separately with cold and warm caches. Record chapter/model versions,
   app revision, OS, GPU/driver, power mode, worker/thread limits, wall time and peak memory. Record actual providers
   from app logs; do not assume the configured preference was used.
2. Run chapter A's TTS while chapter B renders; then clean while requesting cleaned previews in the editor. Request
   the same uncached frame twice and verify only one cleaning task runs.
3. Change modes during work. Verify newly admitted work adopts concurrency changes and session settings take effect
   at their documented safe boundary. Check chapter navigation, frame edits and IPC responses remain usable.
4. Measure IPC round-trip latency during idle and each workload; report median, p95, maximum and sample count. Use
   a fixed polling interval and the same read-only route. Compare against the baseline instead of inventing an SLO.
5. Press Stop with multiple requests waiting, then during a multi-window cleaning task. Record time to idle and
   confirm no later queued pass starts. An in-flight native pass may finish before cancellation can be observed.
6. Repeat stages and inspect memory after worker idle release. On a test runtime, simulate GPU failure and verify
   forced CPU recovery once, resource release and a useful error if CPU also fails.

Test Windows AMD/Intel/NVIDIA, Linux NVIDIA plus AMD/Intel, and Apple Silicon before changing platform defaults.
Evaluate CUDA where supported, DirectML on supported Windows bindings, CoreML on supported macOS bindings, WebGPU,
and CPU. Verify provider availability in the **packaged** runtime, numerical output and repeated-run stability.
If hardware is unavailable, mark that matrix cell untested. Worker threads do not isolate a native process crash.


## Initial local evidence (2026-11-14)

These are smoke measurements on one machine, not recommended universal limits. Source revision `071de12` plus the
uncommitted implementation changes. Linux x64, AMD Ryzen 7 8845HS (16 logical CPUs), 28,676,608,000 bytes total RAM,
Node 24.12.0, ONNX Runtime Node 1.27.0, FFmpeg 8.0.1-3ubuntu2. GPU and VRAM were not measured.

**Real panel detector, CPU, one intra-op thread:** input is the existing
`tools/evals/fixtures/panels/morgana-and-oz-ch3-y0.png`, converted with the app's `yoloxTensor(image, 1280, 256)`.
This is real image data, not a synthetic tensor. Model SHA-256:
`ddc4b7327195818902a13e0686d61649f7005d7990fcdee17bca2de8552e05ff`.
Input tensor SHA-256: `d993540c823e8343e88e8cfe33facfb819da430d7a534c3690f3cdb2105b18ce`.
Session load 132.49 ms; first run 175.41 ms; warm runs 166.87, 161.47, 164.82 ms; child peak RSS
209,866,752 bytes. The output was `[1,6720,6]`. CPU self-reference error was zero; that does **not** validate a GPU
provider or decoded box quality. Decode/preprocessing, IPC and full-stage wall time are excluded.

**Animated TIFF/FFmpeg proxy:** source was the real fixture's 800×700 crop at `(0,555)`; cropped PNG SHA-256:
`4c0100c50200c144db9ac266a713c37d799d3abc8fa657335f61e0b145162af4`.
Background 1920×1080, foreground 1029×900, 8% zoom, two one-second clips at 24 fps, x264 veryfast/CRF 22,
one output encoder thread and one filter thread per process. Preparation took 120.03 ms separately.
Sequential cap 1 took 1,318.36 ms; cap 2 took 735.82 ms. This short two-clip smoke run proves the tool exercises
concurrency and moving scale; it does not establish a saturation plateau or a default slot count.

Tool verification also passed its assert-based self-check, syntax/help checks, invalid-concurrency rejection,
a tiny local Identity graph CPU run and an unavailable-provider run that reported failure rather than CPU timings.
Other models, GPU providers, actual editor responsiveness and packaged-platform behavior remain unmeasured here.

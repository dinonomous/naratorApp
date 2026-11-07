# 20. Seamless model updates, and safer cast naming

Status: **notes, opinion and an implementation plan; nothing built** (2026-10-16). The plan is at the end:
smallest working change per stage, a check script for each piece of new logic, one stage at a time. Two asks from the user:

1. When a model updates, everything derived from it should be brought up to date without the user doing anything.
2. CLIP cast naming goes wrong in predictable situations. Restrict naming there, and score the evidence.

Related: [08](08-face-recognition.md) (per-member score scale), [16](16-face-encoder-finetune.md) and
17 ([results](17-arcface-app-test-results.md)) (fine-tuned encoder), memory notes on reference selection and the CLIP identity band.

---

## 1. Derived data follows the model, automatically

### The rule

Every value a model produced is stored with the model's tag. When the tag a pool resolves to changes (a download
of a new version, or a new dev file), everything carrying the old tag is redone in the background. It happens
before anything reads it again, never mid-run, and the user never presses a button.

### Where it stands today

| Derived data | Tagged with its model? | Redone today when the model changes? |
|---|---|---|
| Cast centroids (`cast_members.centroid`, `embeddingModel`) | yes | **partly**: castId calls `refreshSeriesEmbeddings` for the series it runs on. Every other series keeps stale centroids, and the Cast page shows "no usable gallery" for them until a chapter of that series runs |
| Panel face vectors (`panel_faces.embedding_model`) | yes | partly: re-embedded per series by the same refresh; cached vectors with another tag are not reused (`castIdentify.ts`) |
| Bubbles (`panel_bubbles.model`, `panels.bubbles_model`) | yes | yes, on the next castId of that chapter (and the auto frame and text-only verdict with them) |
| Faces (detected boxes) | via the facebubble version | only when castId re-detects |
| Auto frame (`panels.auto_trim_bbox`) | **no** | **no**: the frame model writes it at chunk time; a new frame model only lands through the Frames tab's Auto-frame |
| Text-only verdict (`panels.text_only`) | no (cleared with the bubbles) | with the bubbles |
| Cleaned panels (cache) | yes, keyed by bubbles model + `CLEANING.version` | yes, lazily |
| Music analysis | yes (`MUSIC_ANALYZER_VERSION`) | yes, lazily |
| Speaker model output (coming, [speaker-model.md](../../training/speaker-model.md)) | to design in | to design in |

### What to build

1. **Tag what isn't tagged:** a `frame_model` column beside `auto_trim_bbox`. The future speaker output gets a
   tag from its first version.
2. **One background refresher, keyed by model name:** `models/store.ts` already knows when a model's version
   changes, after a download completes. A small registry maps model name to "refresh what it produced":
   - `face-embed` → `refreshSeriesEmbeddings` for **every** series with a cast, not only the one running;
   - `frame-detector` → re-frame every panel whose `frame_model` is stale and has no hand frame;
   - `facebubble` → mark chapters stale. Re-detecting is heavy and invalidates face rows and names, so this one
     is queued per chapter and runs only when the user opens it or a run reaches it. Never silently for the
     whole library.
3. **Run it like a job:**
   - it appears in the Activity feed;
   - it can be cancelled;
   - it runs at idle priority and never alongside a chapter run;
   - it resumes after a restart, because the stale tags are the to-do list.
4. **A check script pins it:** given rows tagged A and a model now resolving to B, the refresher touches exactly
   the A rows and never a hand edit (hand frames, hand-named faces, rejected names).

**Opinion:** the CLIP centroids are the one to do first. They are cheap to recompute (embeddings of a few hundred
references), and a stale gallery silently names nobody. The facebubble re-detect is the one to keep manual: it
throws away face rows people may have named by hand.

---

## 2. Cast naming: restrict where it fails, score the evidence

### The user's observations

1. **Crowded panels** (many people) get wrong names.
2. **Faces without visible features** (eyes, eyebrows, mouth hidden or not drawn: back of the head, hair over the
   eyes, heavy shadow) get wrong names.
3. **The same character rarely appears twice in one panel**, so a second face matching the same person should
   lose weight.

### Opinion on each

**1. Crowded panels.** The faces are small, and CLIP at 224 px sees mostly hair and colour. Measures that fit
what exists:
- raise `minFacePx` with the number of faces in the panel, or require a larger gap (`minGap`) as the count grows;
- solve each panel as one assignment (below), so two faces competing for the same name are decided together.

**2. Missing features.** This is a face-quality problem, and it is where the encoder is least reliable.
- **Abstain, don't guess:** a face with no visible eyes or mouth gets no name automatically. It stays in its
  group for a person to name.
- **How to detect it, cheapest first:**
  - the facebubble detector's own confidence (`detect_conf`) is lower on such faces, so measure whether a
    threshold on it separates them;
  - a small quality output on the facebubble model ("face features visible" yes/no), trained from faces the user
    marks in a later labelling round;
  - an anime face-landmark model. Licences need checking first; several are non-commercial.
- Note: a quality score to choose REFERENCE faces was measured and rejected earlier (memory: cast reference
  selection). This is a different use, deciding whether to name at all, so it needs its own measurement on
  tagged faces.

**3. One person per panel. I agree, and it should be a hard constraint, not just a weight.**
- Per panel, solve names as a one-to-one assignment (Hungarian over face × member scores, each face also allowed
  "unknown"). The best total wins, not each face greedily.
- Exceptions exist (a reflection, a photo, a flashback inset, a split-screen panel). So allow a duplicate only
  when both scores are very high, and flag it for review.

### More situations that cause wrong names

| Situation | Why it fails | Possible measure |
|---|---|---|
| Very similar characters (siblings, twins, uniforms) | the encoder sees the same features | a larger gap for members whose centroids are close; warn when two members' centroids are within the identity band |
| Chibi / super-deformed versions | a different drawing style of the same person | separate references per style, or abstain on chibi (the facebubble detector could learn a chibi flag) |
| Younger or older self (flashback, time skip) | genuinely different appearance | a separate cast entry, or a tag per arc |
| Photos, posters, reflections, statues | a real face, but not a presence in the scene | assignment exception; low priority |
| Colour-filtered panels (sepia flashbacks, red lighting) | colour cues that CLIP leans on are gone | a greyscale embedding for those panels, or a lower trust weight |
| Faces cut by the panel edge | half a face | treat as "features missing" |
| Silhouettes, darkness | no features at all | abstain |
| Extreme expressions or effects | features distorted | lower trust; let continuity decide |

### Context that can ADD evidence (the points idea)

The user's "point-based system" idea is sound. It just needs to be measured, not hand-tuned. Evidence beyond face
similarity:
- **Continuity:** the same person in the previous panel of the same scene, at a similar size and position.
- **Speaker links:** once the speaker model exists, a bubble's speaker and a name said in the text ("Davina!",
  read by OCR) point at who is present.
- **Chapter cast:** who the narration or earlier panels already placed in this chapter.

**How to combine:**
1. Start with the hard rules: the assignment constraint and the abstain conditions above. They need no weights.
2. Then add each extra signal as a score term with a hand-set weight, one at a time. Each term gets measured on
   the user's tagged faces (the face bench and `eval:grouping-sweep` already exist) before it stays. Keep it only
   if wrong names fall without losing many right ones.
3. If the hand-set weights stop improving, learn them from the tagged faces with a simple logistic model. That
   is still a points system, just with measured weights.

### Measuring it

- **Two numbers:** wrong names (worse) and missed names (cheaper: a person names them) on the user's tagged faces,
  split by panel crowding (1, 2-3, 4+ faces) and by the quality conditions above.
- **One change at a time,** each with its before and after.

---

## Implementation plan

The smallest working change per stage. Each stage leaves one check script behind and is verified before the next
starts. Found while planning: `refreshSeriesEmbeddings` already does nothing when vectors are current ("only
embeds what's missing"), and castId already re-detects bubbles when the facebubble tag changes. So most of part 1
is wiring, not new logic.

### Part 1: derived data follows the model

**M1. Tag the auto frame.**
- `panels.frame_model` (text, null = not by the frame model), via `pnpm db:generate`.
- `frameChapter` writes it. The tag is `modelVersion('frame-detector')`, else `frame/dev-<12 hex>` from
  `devModelHash`, the same idea as `bubblesModelTag()`.
- Repository: `listPanelsNeedingFrame(chapterIds?)` returns panels without a hand frame whose `frame_model` is
  not the current tag. `frameChapter` uses it instead of its own filter. A rule frame (`frame_model` null)
  counts as stale, so the model replaces it.
- Check: `tools/checks/db.check.ts` gets the staleness cases (hand frame skipped, old tag picked, current tag
  skipped).

**M2. One refresher, run after startup and after each model download.**
- `pipeline/modelRefresh.ts`. It lives in `pipeline/` because it calls two features (cast, chunking), and only
  `pipeline/` may know several features. It:
  1. calls `refreshSeriesEmbeddings` for every series with a cast (cheap when current);
  2. re-frames every chapter with stale frames (M1's query).
- Triggered from `main.ts`: once at startup, and from `onModelsChange` when the state turns `ready`.
- Never alongside a run: if `listActiveRuns()` is non-empty it does nothing, and the next trigger tries again.
  One run at a time (a module-level promise).
- Logged per series and chapter. A `jobs` row for the Activity feed is skipped until someone asks for it there.
- Facebubble: nothing to build. castId's existing `bubblesModel` check redoes it per chapter when it runs, and a
  silent library-wide re-detect would drop hand-named face rows.
- Check: the refresher's decision ("skip while a run is active, else refresh") is small; it gets a
  `tools/checks` case with stubbed refresh functions.

### Part 2: safer naming, measured first

**N1. Measured (2026-10-16): the face bench already does this.**
- `pnpm bench:run arc-1.0` (tools/evals/face-bench): 616 human-verified faces, the app's own `decideName`, with
  slices for crowded panels, hard angle and occluded faces.
- arc-1.0 is the shipped encoder (`resources/models/vision_model.onnx`, tag `dev-504b6abd44d2`).

  | TEST faces | Known right | Known wrong | Abstain | Strangers claimed | New characters claimed |
  |---|---|---|---|---|---|
  | arc-1.0 | 84.6 % | 1.2 % | 14.2 % | **14.7 %** | 7.7 % |

  | Slice | Right | Wrong |
  |---|---|---|
  | 3+ faces in the panel (107) | 87 % | 1 % |
  | solo panel (60) | 77 % | 3 % |
  | hard angle (13) | 69 % | 0 % |
  | occluded (3) | 67 % | 0 % |

- **Crowded panels are not where wrong names are, on this bench.** The wrong names that remain are mostly unknown
  faces (extras, non-faces, characters nobody enrolled) given a cast name: 14.7 % of strangers.
- **Too few occluded or hard-angle faces to judge N4.**
- **The bench covers Mafia Nanny and Morgana only.** The failures the user sees may come from Raising Villains or
  True Beauty. Adding a reviewed sample from those series (`bench:build`, review page, `bench:freeze`) is the next
  measurement before N3 or N4 is decided.

**N2. Tried and rejected (2026-10-16).**
- `oneNamePerPanel` (greedy: the best score keeps a duplicated name), run on the bench with castId's per-face
  pass.
- Result: known right / wrong and strangers claimed unchanged; **new characters claimed 7.7 % → 12.3 %**. Duplicate
  names within a panel almost never happen here. A demoted face is renamed by the group pass right after, often to
  somebody else.
- Code removed. Revisit only if a bench from the user's failing series shows same-panel duplicates.

**N3. Crowded panels need a clearer win.**
- `minGap` grows with the number of faces in the panel: one `castConfig` knob, set from N1's numbers.
- No new code path: `decideName` already takes `minGap` as an option.

**N4. No visible features, no name.**
- If N1 shows `detect_conf` separates featureless faces, use a `castConfig.minNameConf`: below it, a face is
  detected and grouped but never auto-named.
- If it doesn't separate them, nothing ships here. The fix becomes a "features visible" output on the facebubble
  model in a later speaker-model round ([speaker-model.md](../../training/speaker-model.md)).

**N5. Context evidence (continuity, speaker links, names in the text).**
- Deferred. Each signal is added and measured one at a time after N2 to N4 land, and speaker links only once the
  speaker model exists.

### Order and size

Part 2 first (the user's call, 2026-10-16): N1 done, N2 rejected. Next is a bench sample from Raising Villains /
True Beauty, then N3 or N4 only if it shows the failure. Then M1 → M2. Each is a small diff: M1 is one column, one query and one tag; M2 is one module and
two call sites; N2 is one pure function. N1 needs nothing but local evals, no paid calls.

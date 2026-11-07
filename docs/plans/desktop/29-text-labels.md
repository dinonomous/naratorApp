# 29 — Dev labelling: speakers, text boxes, text-only verdicts

The facebubble model misses free text (`text_free`, the lettering outside bubbles). The card's 0.78 recall is
measured against the **teacher's** labels, so the real miss rate is unknown and the teacher's misses are baked into
the student. A person marking a panel's text gives both: training labels, and a held-out number that isn't the
teacher grading itself. A text-only verdict is collected in the same pass, for the text-only class (see the
facebubble next-training notes: frame + text-only as detector classes).

**Built 2026-11-01** (typecheck, `pnpm check` incl. db.check, lint green; `labelling.chapter` verified live over CDP on
Raising Villains ch31; the editors not yet clicked through in the window). Development builds only, like speaker labelling: compiled out of the packaged renderer, refused by main when packaged.

## Decisions

- **A reviewed panel stores its FULL text set, not the additions.** Confirm saves every `text_free` box on the panel
  (detected ones kept, false positives removed, missed ones drawn). Additions alone can't say "this panel has no
  other text", which is what a training label and a benchmark both need. Same reason `speaker_labels` stores its
  own boxes: `panel_bubbles` rows are replaced on every re-detection.
- **The review row is the label for "checked".** A panel with zero text still gets a row, so "no text" and "nobody
  looked" stay different.
- **Text-only here is a label, not the app's verdict.** `panels.text_only` is castId's rule output (and the editor
  inspector's product toggle); training needs to know a person said so. The dev toggle writes the label and, when
  it disagrees with the panel, also calls the existing `narration.setTextOnly` from the renderer so the app uses
  the corrected verdict. No new main-side cross-feature import.
- **`panels.updateBbox` clears both**, as it clears speaker labels: the boxes describe pixels that moved.

## Schema (`shared/db/schema.ts`, then `pnpm db:generate`)

```
text_reviews  panel_id PK -> panels (cascade), text_only boolean not null, timestamps
text_labels   id, panel_id -> panels (cascade), x1 y1 x2 y2 (panel-crop px), timestamps; index on panel_id
```

## Files (all new unless noted)

| Piece | Where |
|---|---|
| Repository: `getForPanels`, `replaceForPanel(panelId, textOnly, boxes)` (one transaction), `clearForPanel`, `counts()` | `main/shared/db/repository/textLabels.ts` |
| `assertDev()` + `devProcedure` (FORBIDDEN when `app.isPackaged`) in `dev.ts`; router `labelling.*`: `chapter(chapterId)` → each panel's detected `text_free` boxes + its saved review; `saveText({panelId, textOnly, boxes})` → `{ reviewedPanels }` | `main/features/labelling/router.ts` |
| Mount `labelling` | `main/trpc/router.ts` (one line, edit) |
| Clear on crop move | `main/features/library/routers/panels.ts` `updateBbox` (one line, edit) |
| `DEV_TOOLS` flag (`NODE_ENV !== 'production'`) | `renderer/components/dev/devTools.ts` |
| Text editor (detected boxes dashed, checked solid, click removes, drag draws, Text-only box, Confirm) | `renderer/components/dev/TextEditor.tsx` |
| Chapter read + mode (off / speakers / text), one per Cast ID view | `renderer/components/dev/LabellingContext.tsx`, provider in `pages/library/chapter.tsx` |
| A card's editors as overlay / buttons / footer | `renderer/components/dev/PanelLabelling.tsx`, called by `PanelCard.tsx` |
| Round trip + cascade + updateBbox clear | `tools/checks/db.check.ts` (edit) |

## Moving what already exists

Speaker labelling is dev-only today but spread through product files. It moves into the same two folders:

| Today | Moves to |
|---|---|
| `panels.saveSpeakers` (library router) | `labelling.saveSpeakers` |
| `speakerLabels` on every `panels.listForChapter` row (packaged builds read it too) | `labelling.chapter(chapterId)`, which also returns the text boxes + review: one dev query per chapter |
| `features/cast/speakers.ts` (pure; MCP, eval, check, renderer import it) | `features/labelling/speakers.ts` (imports updated; content unchanged) |
| `SPEAKER_LABELLING` + prefs in `SpeakerOverlay.tsx` | `DEV_TOOLS` in `components/dev/devTools.ts` |
| `SpeakerOverlay.tsx` + PanelCard's ~150 lines of speaker state/drawing | `components/dev/SpeakerOverlay.tsx` + `components/dev/SpeakerEditor.tsx` |
| FaceGroupsSection's "Label speakers" switch | `components/dev/LabellingToolbar.tsx` (speakers / text mode switch + counts) |
| `mcp/tools/speakers.ts` `app.isPackaged` check | stays in `mcp/` (it's an MCP tool), calls the shared `assertDev()` from `features/labelling/dev.ts` |

After the move PanelCard and FaceGroupsSection keep one `{DEV_TOOLS && …}` line each; the editors share one
drag-to-draw hook (`components/dev/useDrawBox.tsx`) instead of two copies.

## Training side (after the app side lands)

`training/facebubble`: read `text_reviews`/`text_labels` from the app.db COPY. For a reviewed panel the hand boxes
replace the teacher's `text_free` labels; reviewed test-chapter panels become the `text_free` benchmark
(person-only, as with speakers). `text_reviews.text_only` feeds the text-only class.

## Not built

- No MCP tool for it: an agent's boxes were poor in plan 26 (mean IoU 0.23).
- No missed-bubble/face marking here: speaker labelling already draws those.

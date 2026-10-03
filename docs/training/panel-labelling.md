# Panel labelling rule (webtoon / manhwa / manhua)

One rule for every chapter used to train or test the panel model (plan 11 §A, plan 13).

## What a panel is

1. **One panel = one continuous framed image.** Two images in separate frames are two panels, even when they sit on
   one dark backdrop, one above the other.
2. **Full-bleed art with no frame** is the art region between two gutters.
3. **Caption-only cards are NOT panels.** That means text on a plain background with no art, like "BUT MEANWHILE…",
   "IS IT DONE?" or "TWO HOURS LATER" on a flat colour. Don't draw a box for them. The bubble model finds their text,
   and OCR will read it for the narrator later. (User decision, 2026-10-03.)
   - Don't delete the ones already in a chapter: deleting a panel also deletes its narration, and the narrator still
     uses them today.
   - The gate (`apps/desktop/tools/evals/chunk-eval.ts`) finds caption-only panels automatically and ignores them. The training export has to
     skip them the same way before the next retrain.
4. **A lone bubble in the gutter is not a panel.** It belongs to the panel its tail points to (rule A below).

## The box

5. **Rule A: side bubbles go inside the box.** The box widens to include every bubble attached to the panel, so text
   is never cut.
6. **Gutter bubbles** belong to the panel their tail points to, or the one they are read with. That panel's box
   extends to include them.
7. **Gutter space is never inside a box.** The box edge is the frame edge, or the art's edge for full-bleed art.
   Neighbouring boxes don't overlap.
8. **No editorial trims in the panel box.** Cropping for the video belongs in the Frames editor (`trimBbox`), never in
   the panel box.

## Workflow

- Correct a chapter in the editor, then say which chapters are done. Only those go into the export
  (`training/panels/config.yaml` → `golden`).
- **Never re-chunk a corrected chapter:** the chunk stage deletes and recreates its panels.
- **Test chapters** (`test:` in `training/panels/config.yaml`) are the yardstick. They have to follow this rule exactly, or the gate in
  `apps/desktop/tools/evals/chunk-eval.ts` measures the labels instead of the model.

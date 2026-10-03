# Styling

The design tokens, fonts, CSS modules and shadcn components in `apps/web`, and how they relate to the desktop app's "ink and paper" design language.

## Key files

| Path | Role |
|---|---|
| `apps/web/styles/globals.css` | Tailwind 4 entry, `:root`/`.dark` tokens, `@theme inline`, base layer |
| `apps/web/app/layout.tsx` | `next/font/google` fonts exposed as CSS variables |
| `apps/web/components/home/home.module.css` | Homepage styles, scoped tokens under `.site` |
| `apps/web/app/beta/beta.module.css` | Beta form styles, scoped tokens under `.page` |
| `apps/web/components/ui/button.tsx`, `apps/web/components/ui/input.tsx` | shadcn components |
| `apps/web/components.json` | shadcn config (style `radix-nova`, RSC on, lucide icons, `@/` aliases) |
| `apps/web/postcss.config.mjs` | Only `@tailwindcss/postcss` |
| `apps/desktop/renderer/styles/globals.css` | The desktop's tokens that `globals.css` here was copied from |

## Three layers

1. **Global tokens + Tailwind utilities** (`globals.css`): used by the auth/account/privacy/consent/admin pages, written as utility classes (`text-foreground`, `bg-table`, `text-muted-foreground`, `font-serif`, `text-brand`, `text-destructive`).
2. **Homepage CSS module** (`home.module.css`): one big hand-written stylesheet, everything hangs off `.site`, which redeclares its own custom properties (`--ink`, `--paper`, `--seal`, stage colours, `--display/--serif/--sans/--mono`).
3. **Beta form CSS module** (`beta.module.css`): `.page` maps local variables to the global tokens (`--ink: var(--home-ink)`, `--seal: var(--brand)`, ...) and every other rule is a flat class that resolves through the DOM.

Why modules for the two big pages: they were ported from design prototypes (`Main.dc.html`, `Beta.dc.html`, see [../HOMEPAGE.md](../HOMEPAGE.md)) whose class structure was kept as authored. New app-like pages should use Tailwind utilities and the tokens, like the auth pages.

## Tokens (`globals.css`)

Copied from the desktop's stylesheet, trimmed to what this site needs ("copied, not imported, per CLAUDE.md: apps don't reach across each other"). There is no shared package for tokens, so a token change in the desktop does not propagate here.

| Token | Light value | Use |
|---|---|---|
| `--table` | `#f3f1ed` | Page background (`body` is `bg-table`): "warm table" |
| `--background`, `--card` | `#ffffff` | Sheets |
| `--foreground` | `#1f1e1c` | Text |
| `--muted-foreground`, `--faint` | `#6e6a63`, `#a29e96` | Secondary text, placeholders |
| `--primary` | `#141414` | Ink: primary buttons |
| `--brand` | `#d2472a` | The one saturated colour, "seal": links, focus ring |
| `--destructive`, `--success` | `#b42318`, `#2e7d4f` | States |
| `--border`, `--input` | `#e7e4de`, `#d9d5ce` | Lines and field borders |
| `--radius` | `10px` | Radii derive via `@theme inline` (`sm`..`xl`) |
| `--home-ink`, `--home-cap`, `--home-cap-border`, `--home-tone` | `#141414`, `#fbf7ec`, `#e6d9b6`, 16% ink | Homepage and beta form; the design's ink differs slightly from `--foreground`, hence separate tokens; `cap` is the manhua caption-box paper |
| `--stage-<name>` and `--stage-<name>-bg` | per stage | Pastel pipeline tiles: chunk, cast, vision, narr, tts, video |

`@theme inline` bridges tokens to Tailwind colours (`--color-brand: var(--brand)` etc.), so a utility like `text-brand` follows the variable.

The base layer applies `border-border` and `outline-ring/50` to everything, sets body to `bg-table font-sans text-[14px] text-foreground`, and gives placeholders `--faint`.

## Dark mode

`globals.css` defines a `.dark` block and `@custom-variant dark (&:is(.dark *))`, inherited from the desktop (whose editor is always dark). Nothing in this app adds the `dark` class and there is no theme script, so the site is light-only. The `dark:` classes inside shadcn's `button.tsx` and `input.tsx` are inert. The homepage's dark "editing room" band is a local `.sheetDark` style, not this mechanism.

## Fonts (`layout.tsx`)

| Font | CSS variable | Use |
|---|---|---|
| Figtree | `--typeface-sans` | UI text |
| Newsreader (normal + italic) | `--typeface-serif` | Titles (`font-serif`) and anything the narrator says; italic is used by the homepage step cards |
| Dela Gothic One (weight 400 only) | `--typeface-display` | Homepage SFX lettering |
| Geist Mono | `--typeface-mono` | Ids and measured figures |

All four are loaded through `next/font/google` (self-hosted at build time) on every page, including the plain auth pages that use only sans and serif. The class names go on `<body>`; `:root` also declares fallback stacks for `--typeface-sans/serif`, and the body-level class values win where they apply. The CSS modules append fallbacks: `var(--typeface-display), "Arial Black", Impact, sans-serif`.

## `components/ui` (shadcn)

Only `Button` and `Input`. Follow the repo rule: add components with the CLI from this folder (`pnpm dlx shadcn@latest add <name>`, run in `apps/web`), never hand-write them, then restyle only what needs it.

- Config: `components.json` uses style `radix-nova`, `rsc: true`, `baseColor: neutral`, `iconLibrary: lucide` (the `lucide-react` package is not in `package.json`, so it must be added before installing an icon-using component), and aliases `@/components`, `@/lib/utils`.
- `Button` restyle: `rounded-full` (a comment says the generated `rounded-lg` was replaced because the design language uses pill buttons). Variants in use: `default`, `outline`, `destructive`, sizes `default`, `sm`.
- `cn` comes from the `cn` npm package via `lib/utils.ts` (`export { cn } from "cn"`); components import it from `"cn"` directly. Both paths work.
- Uses `Slot` from the umbrella `radix-ui` package for `asChild`.

## Shared design language with the desktop

Same ideas, kept in sync by hand: white sheets on a warm table, ink for text and the primary action, one saturated colour (the seal, `brand`) used sparingly, pill buttons, Newsreader serif for titles and narrator speech, Figtree for UI, Geist Mono for ids, per-stage pastel tiles, and the caption box (manhua caption) for narrator text (`--home-cap`). Differences: body text is 14px here (the desktop's UI text is 13px), the homepage and beta form use a 16px root of their own, and the web app has no sidebar and no theme switching.

## Gotchas

- Tailwind 4 spacing utilities are numeric scale values: `min-w-275` and `max-w-55` in `AdminBeta.tsx` are legitimate (275 x 0.25rem = 68.75rem).
- Do not import the desktop's CSS: the apps deliberately do not reach across each other; copy the token instead and note it here.
- A new token used in a CSS module needs to be defined either in `globals.css` (global) or in the module's root block (`.site` / `.page`), because module classes only see variables defined on an ancestor.
- Homepage colours in `.site` duplicate some global values (`--seal` = `--brand`, `--table`); a rebrand must touch both.

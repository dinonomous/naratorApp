# Search, share previews and AI answers (SEO/GEO)

What makes the site findable by search engines and quotable by assistants. Built 2026-10-25 from the 17-item
SEO/GEO list; the person-side items (Search Console, signing, off-site mentions) are at the end.

## Key files

| Path | Role |
|---|---|
| `lib/site.tsx` | `SITE`: name, descriptor ("Narrator: manhwa recap video maker"), the one-line description, URL, contact email, author. Every title, JSON-LD block, llms.txt and the share image read it, so the wording is identical everywhere. Also `JsonLd` (escapes `<`). |
| `lib/guides.ts` | The question pages (`GUIDES`) and the changelog (`CHANGELOG`). One source for the HTML page and the Markdown in `llms-full.txt`. |
| `app/layout.tsx` | `metadataBase`, title template `%s · Narrator`, default OG/Twitter, Vercel Web Analytics |
| `app/robots.ts`, `app/sitemap.ts` | Everything crawlable; AI search and training bots named and allowed; sitemap lists the public pages |
| `app/opengraph-image.tsx` | 1200×630 share image, built at build time (Figtree from `assets/`, hero poster, CC BY credit) |
| `app/icon.svg`, `app/apple-icon.png`, `public/icon.png` | The seal. The PNGs are rasterised from the SVG; regenerate them if it changes |
| `app/guides/`, `app/changelog/`, `app/about/`, `app/terms/` | Content pages, in `components/ContentPage.tsx` (homepage nav + footer) |
| `app/llms.txt/`, `app/llms-full.txt/` | Markdown map of the site, and every guide plus the FAQ in one file |
| `public/.well-known/security.txt` | Contact + expiry (renew before 2027-10-25) |
| `public/<key>.txt`, `scripts/indexnow.mjs` | IndexNow key and the ping: `pnpm -C apps/web indexnow` after a deploy that changes content |
| `e2e/seo.spec.ts` | robots/sitemap/llms list every guide, JSON-LD types, canonical, noindex on private pages, each guide opens with its answer |

## Rules

- **Canonicals are per page.** One in the root layout would be inherited by every page and point them all at `/`.
- **Private pages are `noindex`, not disallowed** (account, consent, sign-in, desktop hand-off, admin, download). A robots.txt Disallow would hide the noindex from crawlers, and a linked URL could then be indexed bare. The client-component pages carry it in a sibling `layout.tsx`.
- **A page that sets `openGraph` replaces the parent's whole object**, so it must carry `images`/`siteName` over (guides do, via `parent`).
- **A guide opens with the sentence that answers its title.** That is the sentence assistants quote; `e2e/seo.spec.ts` checks it is on the page.
- **No ratings in JSON-LD** until real reviews exist.
- **New page?** Add it to `sitemap.ts` and, if it's useful to an agent, to `llms.txt`.

## Lighthouse (2026-10-25, mobile, simulated)

SEO 100, accessibility 100 (after darkening the seal to `#cf4528` for 4.5:1 white text). Performance ~75: the simulated LCP
(~7.8 s) comes from main-thread time on a long page under 4× CPU throttling; the observed LCP was 0.12 s locally. The
cheap remaining win is the 1920×1080 step posters shown at ~330 px (about 800 KB).

## Done by a person, not code

- Search Console and Bing Webmaster Tools: verify the domain, submit `https://narrator.dineshwar.me/sitemap.xml`.
- Vercel dashboard: enable Web Analytics on the project (the `<Analytics />` script 404s until it is on).
- Run `pnpm -C apps/web indexnow` after deploys that change content.
- Signed installers, off-site mentions, the monthly "best AI manhwa recap maker" check: see the plan in memory / the 17-item list.

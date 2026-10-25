// The one place the site describes itself. Titles, JSON-LD, llms.txt and the share image all read from here,
// so the name, descriptor and one-line description stay word for word the same everywhere.
export const SITE = {
  name: "Narrator",
  url: "https://narrator.dineshwar.me",
  // "Narrator" alone is Windows' screen reader; the descriptor travels with the name everywhere it is listed.
  descriptor: "Narrator: manhwa recap video maker",
  description:
    "Narrator is a desktop app that turns manhwa, manhua and manga chapters into narrated recap videos, for about $0.20 a chapter on your own AI key or your Claude or ChatGPT plan.",
  email: "dineshwar9181@gmail.com",
  author: "Dineshwar",
} as const;

/** JSON-LD as a script tag. `<` is escaped so a string in the data can never close the tag. */
export function JsonLd({ data }: { data: object }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}

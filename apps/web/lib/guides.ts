// Question pages (SEO list item 9). Each one opens with a sentence that answers its question, because that is
// the sentence search engines and assistants quote. One source renders both the HTML page and the Markdown in
// llms-full.txt, so the two never drift.
import { COMPARE } from "@/components/home/data";

export type Section = { h: string; p?: string[]; list?: string[]; table?: { head: string[]; rows: string[][] } };
export type Guide = { slug: string; title: string; description: string; updated: string; answer: string; sections: Section[] };

export const GUIDES: Guide[] = [
  {
    slug: "how-to-make-a-manhwa-recap-video",
    title: "How to make a manhwa recap video",
    description: "Make a narrated manhwa recap video from a chapter in about five minutes, for about $0.20 of AI usage.",
    updated: "2026-10-25",
    answer:
      "Add a chapter to Narrator and it makes the whole recap for you: it cuts the panels, recognises the cast, writes and voices the script, and renders the video. It takes about five minutes and around $0.20 of AI usage per chapter.",
    sections: [
      {
        h: "What you need",
        list: [
          "Narrator, a desktop app for Windows 10 or later and macOS 13 or later on Apple Silicon. It is in closed beta: apply at narrator.dineshwar.me/beta.",
          "An AI key from OpenRouter, Gemini or Sarvam. Or skip the key and run chapters from Claude Code or Codex on the plan you already pay for.",
          "A series. MangaDex and Webtoons are built in, so you search, follow, and new chapters land in your library.",
        ],
      },
      {
        h: "The steps",
        list: [
          "Follow the series and open a chapter.",
          "Panels: a detection model built for webtoon and manga layouts cuts the chapter into panels in reading order and frames each one for widescreen.",
          "Cast: every face is matched against the series' own cast list, so characters are named the same way in every chapter. When it isn't sure who someone is, it asks you once.",
          "Script: the AI model you picked writes the narration with a hook up front, tight pacing, and callbacks to earlier chapters.",
          "Voice: the English voice runs free on your computer. Pick a voice or blend two, and set the speed and pauses for each mood. Hindi narration uses a Hindi voice.",
          "Video: Narrator renders the clips, can paint the speech bubbles out of every frame, and makes a thumbnail.",
        ],
      },
      {
        h: "Check and fix before you post",
        p: [
          "Every line of narration can be edited. Change one and only that line is voiced again, then the video updates. You can also adjust any panel cut, any video frame, and the music and sound effects in the editor.",
        ],
      },
      {
        h: "What it costs",
        p: [
          "Panel cutting, face matching, the English voice, text removal and the video render all run on your computer for free. The only paid part is the AI model that reads the panels and writes the script, about $0.20 a chapter with the default models, billed by your provider. Narrator never limits how many chapters you make.",
        ],
      },
      {
        h: "Doing it by hand instead",
        p: [
          "Without a tool, a recap means cutting panels in an editor like CapCut, writing the script in ChatGPT, recording or generating the voice, and lining it all up. That is usually a few hours per chapter.",
        ],
      },
    ],
  },
  {
    slug: "narrator-vs-magarecap-recapmanga-fluxnote",
    title: "Narrator vs MagaRecap, RecapManga and FluxNote",
    description:
      "How Narrator compares with MagaRecap, RecapManga and FluxNote on price, chapter limits, AI models and where your files live.",
    updated: "2026-10-25",
    answer:
      "MagaRecap, RecapManga and FluxNote are monthly subscriptions with a cap on chapters that run on their servers. Narrator runs on your computer, has no chapter limit, and you pay your own AI provider about $0.20 a chapter.",
    sections: [
      {
        h: "Side by side",
        table: {
          head: ["", ...COMPARE.cols.map((c) => c.name), "Narrator"],
          rows: COMPARE.rows.map((r) => [r.k, ...r.v, r.us]),
        },
      },
      {
        h: "A busy month: 100 chapters",
        p: [
          "What each option costs to cover 100 chapters. Competitor prices are their publicly listed plans, so check their sites for current pricing.",
        ],
        list: [
          "Narrator: about $20 of AI usage, no cap.",
          "MagaRecap: $49 on the Plus plan, which covers about 120 chapters of scripts.",
          "RecapManga: $49 on S-Class, which covers about 90 chapters, then top-ups.",
          "FluxNote: $140 on the Ultra plan, 150 videos, with generated art instead of the real panels.",
        ],
      },
      {
        h: "When a recap site is the better fit",
        list: [
          "You don't want to install anything, or you only have a phone or a Chromebook.",
          "You want new art generated for each scene instead of the original panels (FluxNote).",
          "You'd rather pay one fixed bill than pay an AI provider for what you use.",
        ],
      },
      {
        h: "When Narrator is the better fit",
        list: [
          "You post a lot and a chapter cap gets in the way.",
          "You want to choose the AI model for each step, or use your Claude or ChatGPT plan through Claude Code or Codex.",
          "You want the same names for the same characters across a whole series.",
          "You want your chapters and videos to stay on your own computer.",
        ],
      },
    ],
  },
  {
    slug: "manhwa-recaps-from-claude-code-or-codex",
    title: "Make manhwa recaps from Claude Code or Codex",
    description:
      "Connect Claude Code or Codex to Narrator over MCP and run recap chapters on your Claude or ChatGPT plan instead of API tokens.",
    updated: "2026-10-25",
    answer:
      "Narrator has a built-in MCP server, so Claude Code or Codex can run a chapter from chat. Reading the panels, writing the script and naming the cast then run on your Claude or ChatGPT plan instead of API tokens, and the voice and video still render free on your computer.",
    sections: [
      {
        h: "Connect in one click",
        p: [
          "Open Settings in Narrator and connect. It finds Claude Code or Codex on your computer and adds Narrator to its MCP servers, with no terminal and no config files to edit. The server only listens on your own computer (127.0.0.1) and every request needs a private token.",
          "For Codex, use a current version of the Codex CLI. Older versions can't use the newest models.",
        ],
      },
      {
        h: "What to ask",
        p: ['Ask in plain words, like "run chapter 12 of my series in Narrator". Claude Code also gets these ready-made prompts:'],
        list: [
          "/mcp__narrator__narrate_chapter runs one chapter's pipeline with your agent as the model.",
          "/mcp__narrator__status summarises what is done, what is running, and what is waiting on you.",
          "/mcp__narrator__work answers any model requests the app has waiting.",
          "/mcp__narrator__make_intro and /mcp__narrator__make_outro write a range video's cold open or end-credits line.",
        ],
      },
      {
        h: "What your agent can do",
        list: [
          "Read the app: series, chapters, stage status, cast, face groups, chapter ranges, recent jobs and usage.",
          "Run and stop chapters, from the start or from any stage.",
          "Stand in for the model: it takes each request the pipeline makes (panel reading, narration, cast decisions, story summary) and sends back an answer, which is checked the same way an API answer is.",
          "Edit like the app's editor does: narration lines, cast names, story memory, the narrator's voice, and a series' settings.",
          "Build range videos: create a range, write its intro and outro, make the thumbnail and render it.",
        ],
      },
      {
        h: "What stays the same",
        list: [
          "Buttons inside Narrator keep using the models you chose in Settings. Only work started from the chat runs on your plan.",
          "The thumbnail image itself still needs an image model through OpenRouter.",
          "The voice and the video always run on your computer.",
          "Agent work counts against your Claude or ChatGPT plan's usage limits.",
        ],
      },
    ],
  },
  {
    slug: "remove-text-from-webtoon-panels",
    title: "How to remove text from webtoon panels",
    description: "Remove speech bubbles, captions and sound effects from webtoon and manga panels automatically, on your own computer.",
    updated: "2026-10-25",
    answer:
      "Narrator removes speech bubbles, captions and sound effects from every panel automatically. A text detector finds the lettering and an inpainting model repaints the art underneath, on your computer, at no cost per panel.",
    sections: [
      {
        h: "Why remove the text",
        p: [
          "In a narrated recap the viewer hears the story. Leaving the bubbles in makes them read it twice, and the text often fights with your subtitles.",
        ],
      },
      {
        h: "How it works",
        list: [
          "A text detector finds lettering in any script: English, Korean, Chinese, and hand-drawn sound effects.",
          "Faces are never touched. Only the words are painted out.",
          "An inpainting model redraws the art behind the words at the panel's full resolution.",
          "Only the part of the panel that appears in the video is cleaned, so nothing is wasted on art the viewer never sees.",
        ],
      },
      {
        h: "You decide where",
        p: [
          "Turn text removal on for a series and every frame is cleaned. Keep the text on any single panel with one switch, for example a sign or a letter the story needs.",
        ],
      },
      {
        h: "Doing it by hand instead",
        p: [
          "By hand this is a content-aware fill or clone-stamp job in Photoshop or a similar editor, one panel at a time. That is fine for a thumbnail but slow for the 50 to 100 panels in a chapter.",
        ],
      },
    ],
  },
];

export type Release = { version: string; date?: string; items: string[] };

// Dates are when the build was published to the beta feed. The first entry is what's in testing now.
export const CHANGELOG: Release[] = [
  {
    version: "Next beta build",
    items: [
      "Run chapters from Claude Code or Codex on your Claude or ChatGPT plan.",
      "Text removal: speech bubbles, captions and sound effects are painted out of every video frame.",
      "Narrator voice: pick a voice or blend two, and set the speed and pauses for each mood, for the whole app or per series.",
      "Watermark: one image or text mark on every clip.",
      "Range videos can open with a cold-open scene taken from the range's own panels.",
      "Unnamed characters are tagged in the script and named after narration, and it asks you when it isn't sure.",
      "Panels that are only text are read on your computer, without the paid vision model.",
      "A model now picks each panel's video frame.",
      "Add a chapter from image files on your computer.",
    ],
  },
  { version: "1.0.1", date: "2026-10-04", items: ["Panel detection now runs on our own model, trained for webtoon and manga layouts."] },
  {
    version: "1.0.0",
    date: "2026-10-04",
    items: ["First closed-beta build: library, panels, cast, narration, voice, video, editor, thumbnails and subtitles."],
  },
];

const cell = (s: string) => s.replace(/\|/g, "\\|");

export function guideMarkdown(g: Guide, url: string, depth = 1): string {
  const h = "#".repeat(depth);
  const out = [`${h} ${g.title}`, "", `Source: ${url} (updated ${g.updated})`, "", g.answer];
  for (const s of g.sections) {
    out.push("", `${h}# ${s.h}`);
    for (const p of s.p ?? []) out.push("", p);
    if (s.list) out.push("", ...s.list.map((li) => `- ${li}`));
    if (s.table) {
      const [head, ...rows] = [s.table.head, ...s.table.rows].map((r) => `| ${r.map(cell).join(" | ")} |`);
      out.push("", head, `|${" --- |".repeat(s.table.head.length)}`, ...rows);
    }
  }
  return out.join("\n");
}

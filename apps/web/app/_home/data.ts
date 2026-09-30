// Everything the homepage shows is real output of the desktop app, pulled from its
// database and storage (docs/HOMEPAGE.md §7): clip captions are the narration rows,
// timed the way video/srt.ts times subtitles, so they line up with the voice.

export type Cue = { start: number; end: number; text: string };

/** Return of the Mad Demon, chapter 1: the first 30 s of the rendered video. */
export const HERO = {
  src: "/home/hero.mp4",
  poster: "/home/hero.jpg",
  series: "Return of the Mad Demon",
  chapter: 1,
  narrator: "The Riot",
  panels: 119,
  runtime: "12:26",
  cues: [
    { start: 0, end: 9.48, text: "The Cliffs of Manjangae. A man in a red robe stands at the edge of the world, having what he clearly believes is a private moment with the void." },
    { start: 9.48, end: 16.46, text: "His name is the Mad Demon, and he is remembering the days he dreamed of becoming the God of Martial Arts." },
    { start: 16.46, end: 19.49, text: "He knew it wouldn't be easy. He wanted it so badly." },
    { start: 19.49, end: 30.01, text: "When he talked about his dream, people acted like he'd lost his mind. So he trained day and night, relentlessly, to prove them right or wrong, he wasn't sure which." },
  ] satisfies Cue[],
};

/**
 * The same chapter's raw strip (y 1150–8050 of 800×159,329 px), with the boxes the
 * chunk stage detected, as % of the crop. Box i is the panel narrated by HERO.cues[i].
 */
export const STRIP = {
  src: "/home/strip.webp",
  aspect: 800 / 6900,
  boxes: [
    { top: 1.39, height: 29.65 },
    { top: 34.52, height: 9.03 },
    { top: 45.54, height: 6.91 },
    { top: 57.49, height: 25.36 },
    { top: 84.3, height: 14.51 },
  ],
};

export type NarratorClip = {
  id: string;
  name: string;
  genre: string;
  voice: string;
  series: string;
  chapter: number;
  src: string;
  poster: string;
  cues: Cue[];
};

export const NARRATORS: NarratorClip[] = [
  {
    id: "riot",
    name: "The Riot",
    genre: "Comedy",
    voice: "A straight recap, with the stakes wildly inflated.",
    series: "Return of the Mad Demon",
    chapter: 1,
    src: "/home/narrator-riot.mp4",
    poster: "/home/narrator-riot.jpg",
    cues: [
      { start: 0, end: 8.5, text: "He lists his credentials, and they are: psychological warfare, stratagems, tactics, lying, and pitting people against each other." },
      { start: 8.5, end: 14.94, text: "And an exceptional tolerance for alcohol. The résumé ends there. That is the final qualification." },
    ],
  },
  {
    id: "descent",
    name: "Descent",
    genre: "Horror, thriller, psychological",
    voice: "Present tense. The room is the evidence.",
    series: "Rendezvous",
    chapter: 1,
    src: "/home/narrator-descent.mp4",
    poster: "/home/narrator-descent.jpg",
    cues: [
      { start: 0, end: 4.02, text: "The bed is empty. He is on his feet. He does not remember standing." },
      { start: 4.02, end: 9.4, text: "The window behind the bed is a hole. He sits on the edge, and the glass is under his feet." },
      { start: 9.4, end: 12.31, text: "His weight moves without him. The floor stops it." },
    ],
  },
  {
    id: "witness",
    name: "The Witness",
    genre: "Romance, drama",
    voice: "Calm. Notices what everyone else walked past.",
    series: "The Mafia Nanny",
    chapter: 37,
    src: "/home/narrator-witness.mp4",
    poster: "/home/narrator-witness.jpg",
    cues: [
      { start: 0, end: 4.26, text: "Mikey stands, refusing to be sent away, insisting he can help." },
      { start: 4.48, end: 11.01, text: "Angelini fixes him with a cold stare and warns that he hopes the day Mikey must know never comes." },
      { start: 11.01, end: 13.58, text: "The boy flinches back, eyes glistening." },
    ],
  },
];

/** Measured on The Mafia Nanny ch. 37 (69 panels), 28 Sep 2026, from the app's own usage ledger. */
export const STATS = [
  { value: "5:49", label: "of narrated video from one 69-panel chapter" },
  { value: "$0.30", label: "in AI calls for that chapter. The English voice runs free, on your computer" },
  { value: "15 min", label: "of machine time. Your part is two quick checks" },
];

export type Step = {
  n: number;
  title: string;
  you: string;
  narrator: string;
  time: string;
  stop?: boolean;
  media: { kind: "video"; src: string; poster: string; w: number; h: number } | { kind: "image"; src: string; w: number; h: number };
  tint: string;
};

export const STEPS: Step[] = [
  {
    n: 1,
    title: "Bring the chapter",
    you: "Search a series, or drop in the chapter images you already have.",
    narrator: "Pulls every page and joins them into one long strip.",
    time: "seconds",
    media: { kind: "image", src: "/home/app-browse.webp", w: 1600, h: 967 },
    tint: "var(--wash)",
  },
  {
    n: 2,
    title: "Check the panels",
    you: "Scroll through. Drag a box if one is off.",
    narrator: "Cuts the strip into panels, slanted ones included, and numbers them in reading order.",
    time: "32 s",
    stop: true,
    media: { kind: "video", src: "/home/app-chunk.mp4", poster: "/home/app-chunk.jpg", w: 980, h: 900 },
    tint: "var(--chunk-bg)",
  },
  {
    n: 3,
    title: "Check the faces",
    you: "Name a new face once. It's remembered for every chapter after.",
    narrator: "Matches every face to your cast, so nobody is “the man” for forty chapters.",
    time: "2 min 13 s",
    stop: true,
    media: { kind: "image", src: "/home/app-cast.webp", w: 1400, h: 1219 },
    tint: "var(--cast-bg)",
  },
  {
    n: 4,
    title: "Read, then write",
    you: "Read it through. Rewrite any line, and only that line is voiced again.",
    narrator: "Works out what happens in every panel, then tells the story with everything so far in mind.",
    time: "6 min 36 s",
    media: { kind: "video", src: "/home/app-narration.mp4", poster: "/home/app-narration.jpg", w: 910, h: 900 },
    tint: "var(--narr-bg)",
  },
];

/** The Mafia Nanny's cast as the app knows it: faces it matched, chapters it found them in. */
export const CAST = [
  { id: "davina", name: "Davina", chapters: 21, refs: 23, faces: 4 },
  { id: "angelini", name: "Mr. Angelini", chapters: 21, refs: 7, faces: 4 },
  { id: "mikey", name: "Mikey", chapters: 18, refs: 6, faces: 4 },
  { id: "nico", name: "Nico", chapters: 15, refs: 8, faces: 4 },
  { id: "val", name: "Val", chapters: 12, refs: 4, faces: 3 },
];

export const STORY = {
  summary:
    "Davina prepares for the Lyon auction to gather intelligence and protect Mikey, though her snooping near Mr. Angelini's electronic safe during a jewelry return sparks a tense, flirty exchange between them. Concurrently, Valentine and Wiz discover that Davina's background is a fabricated digital shell.",
  hooks: [
    "How does a four-year-old child have access to secure mafia transit coordinates?",
    "Who is the masked man who left the blood-stained teddy bear?",
    "What does Mr. Angelini owe Babushka Yakovlevna?",
  ],
};

/** Recaps the app stitched from The Mafia Nanny, each thumbnail generated by its thumbnail stage. */
export const RECAPS = [
  { src: "/home/recap-0.webp", label: "Chapters 7–12", length: "29:36" },
  { src: "/home/recap-1.webp", label: "Chapters 13–18", length: "39:41" },
  { src: "/home/recap-2.webp", label: "Chapters 19–24", length: "31:51" },
  { src: "/home/recap-3.webp", label: "Chapters 25–30", length: "31:20" },
  { src: "/home/recap-4.webp", label: "Chapters 31–36", length: "30:03" },
];

export const COMPARE = {
  cols: [
    { name: "By hand", sub: "ChatGPT, a voice app, CapCut" },
    { name: "Hire an editor", sub: "freelance marketplaces" },
    { name: "AI recap sites", sub: "MagaRecap, RecapManga, FluxNote" },
  ],
  rows: [
    { k: "Time per chapter", v: ["Hours of cutting, writing, recording, editing", "About a day, waiting on someone else", "Minutes"], us: "About 15 minutes, mostly unattended" },
    { k: "What you pay", v: ["Your evening, plus subscriptions", "$5 to $40 a video", "$12 to $140 a month, posting or not"], us: "About $0.30 a chapter, only for what you run" },
    { k: "Chapter limit", v: ["Your stamina", "Their schedule", "20 to 290 a month, by plan"], us: "None" },
    { k: "Pick your own AI model", v: ["Yes", "No", "No"], us: "Any model, per step" },
    { k: "Uses the real panels", v: ["Yes", "Yes", "FluxNote makes new art"], us: "Yes" },
    { k: "Knows the cast across chapters", v: ["If you remember", "Depends on the editor", "Speaker tags within one chapter"], us: "Faces and story, every chapter" },
    { k: "You check before AI is spent", v: ["You do everything", "No", "No"], us: "Panels and faces" },
    { k: "Where your files live", v: ["Your computer", "Sent to a stranger", "Their servers"], us: "Your computer" },
  ],
};

export const FAQ: { q: string; a: string }[] = [
  { q: "How do I get into the beta?", a: "Fill in the one-minute form. We let testers in a small batch at a time and email you when it's your turn, with a download link." },
  { q: "What does “bring your own model” mean?", a: "You paste in an API key from OpenRouter, Gemini or Sarvam and choose which model does each step. The provider bills you for what you use, usually around 30 cents a chapter. There's no chapter limit on our side." },
  { q: "Do I need a powerful computer?", a: "No. Panel cutting, face matching and the English voice run on an ordinary laptop. A faster computer just finishes sooner." },
  { q: "Where do the chapters come from?", a: "Search a series from a supported site inside the app, or drop in chapter images you already have. PNG, JPG and WEBP all work." },
  { q: "Can I change what the narrator says?", a: "Yes. Every line is editable. When you change one, only that line is voiced again and the video updates." },
  { q: "Does it narrate in Hindi?", a: "Yes. Narrator writes the narration in Hindi and voices it with a Hindi voice." },
  { q: "Do you see my chapters or videos?", a: "No. Your chapters, narration and videos stay on your computer. We count usage, like how many chapters you ran and which models you picked, and never the content." },
  { q: "Who owns the videos I make?", a: "You do. Make sure you have the right to use the chapters you narrate." },
];

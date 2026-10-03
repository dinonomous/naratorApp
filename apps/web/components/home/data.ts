// Everything the homepage shows is real output of the desktop app (docs/HOMEPAGE.md §7):
// clip captions are the narration rows, timed the way video/srt.ts times subtitles, so
// they line up with the voice.

export type Cue = { start: number; end: number; text: string };

/**
 * First 27 s of the rendered video of The Mafia Nanny ch. 38: six panels, ending on a panel boundary.
 * Picked for a short first panel (3 s), so the strip starts moving before a visitor scrolls past.
 * Times are the clip plan (`audio_results` duration + pause), which the render matches within 0.05 s.
 */
export const HERO = {
  src: "/home/hero.mp4",
  poster: "/home/hero.jpg",
  cues: [
    { start: 0, end: 3.08, text: "Someone slips into Mikey's room in the dead of night," },
    { start: 3.08, end: 7.46, text: "and the boy wakes to a hand clamped over his mouth before he can scream." },
    { start: 7.46, end: 9.37, text: "It's Davina, finger to her lips," },
    {
      start: 9.37,
      end: 17.92,
      text: "and the panic in his eyes gives way to confusion as he demands to know what's happening. Another fire? No. She tells him they're leaving,",
    },
    { start: 17.92, end: 21.67, text: "and points to a pile of clothes she's already laid out on the bed." },
    { start: 21.67, end: 27.38, text: "He digs in, fists twisting the sheets. He already told Papa he's not going, and he won't." },
  ] satisfies Cue[],
};

/**
 * The same chapter's raw strip (y 4870–15360 of 800×105,251 px, saved at half size), with the boxes the
 * chunk stage detected, as % of the crop. Box i is the panel narrated by HERO.cues[i].
 */
export const STRIP = {
  src: "/home/strip.webp",
  width: 400,
  height: 5245,
  boxes: [
    { top: 0.95, height: 14.43 },
    { top: 15.39, height: 9.5 },
    { top: 26.28, height: 14.93 },
    { top: 43.59, height: 13.33 },
    { top: 57.91, height: 14.71 },
    { top: 85.41, height: 13.62 },
  ],
};

export const STATS = [
  { value: "5 min", label: "to turn a chapter into a 5-minute recap, and getting faster" },
  { value: "$0.20", label: "a chapter in AI costs, paid straight to your provider" },
  { value: "No cap", label: "on chapters. Post every night if you want to" },
];

/** Every step's media sits in a 16:9 frame; recordings are 1920×1080 (docs/HOMEPAGE.md §4). */
export type Media = { kind: "video"; src: string; poster: string } | { kind: "image"; src: string };

export type Step = { n: number; title: string; pitch: string; note?: string; media: Media; tint: string };

export const STEPS: Step[] = [
  {
    n: 1,
    title: "Every series, already in your library",
    pitch:
      "MangaDex and Webtoons are built right in, so there’s no hunting for images. Follow a series and new chapters land in your library the moment they drop, so your recap goes up first.",
    media: { kind: "video", src: "/home/step-1-library.mp4", poster: "/home/step-1-library.jpg" },
    tint: "var(--wash)",
  },
  {
    n: 2,
    title: "Automatic panel extraction",
    pitch:
      "A detection model built for webtoon and manga layouts cuts the whole chapter into clean panels in reading order, borderless and slanted ones included.",
    note: "Want a different cut? You can check and adjust any panel.",
    media: { kind: "video", src: "/home/step-2-panels.mp4", poster: "/home/step-2-panels.jpg" },
    tint: "var(--chunk-bg)",
  },
  {
    n: 3,
    title: "Automatic cast registry",
    pitch:
      "Every face is matched against the series’ own cast registry, so no one is forgotten and nobody is “the man” for forty chapters. Names come from the registry, never from a guess.",
    note: "A new face? Name it once and it’s known for good.",
    media: { kind: "video", src: "/home/step-3-cast.mp4", poster: "/home/step-3-cast.jpg" },
    tint: "var(--cast-bg)",
  },
  {
    n: 4,
    title: "Storytelling that keeps viewers watching",
    pitch:
      "Top-tier AI models write the recap the way the big channels do, with a hook up front, tight pacing, and callbacks to what happened chapters ago.",
    note: "Rewrite any line you like. Only that line is voiced again.",
    media: { kind: "video", src: "/home/step-4-story.mp4", poster: "/home/step-4-story.jpg" },
    tint: "var(--narr-bg)",
  },
];

/** Step 5's render demo: the clip's real loudness peaks (96 buckets, sqrt-scaled) and a 6-frame filmstrip. */
export const RENDER = {
  src: "/home/render.mp4",
  poster: "/home/render.jpg",
  filmstrip: "/home/render-strip.webp",
  cues: [
    {
      start: 0,
      end: 6.93,
      text: "Then he supplies the motive himself. Not cold feet like Raguel, the opposite. The man is third in line,",
    },
    { start: 7.15, end: 11.51, text: "and if he's making a play for Don, his targets are Gabe and Mikey." },
    { start: 11.75, end: 17.71, text: "And it lands all at once. He saw the tracking app. He knows exactly where the safehouse is." },
  ] satisfies Cue[],
  peaks: [
    0.84, 0.77, 0.82, 0.84, 0.63, 0.74, 0.69, 0.63, 0.44, 0.85, 0.16, 0.04, 0.06, 1.0, 0.92, 0.86, 0.69, 0.55, 0.43, 0.62, 0.73, 0.77, 0.45,
    0.67, 0.8, 0.49, 0.43, 0.03, 0.05, 0.89, 0.77, 0.58, 0.79, 0.83, 0.7, 0.72, 0.62, 0.14, 0.0, 0.81, 0.79, 0.67, 0.71, 0.62, 0.72, 0.59,
    0.86, 0.85, 0.32, 0.05, 0.13, 0.78, 0.93, 0.93, 0.66, 0.62, 0.71, 0.61, 0.52, 0.66, 0.6, 0.37, 0.12, 0.0, 0.76, 0.81, 0.69, 0.64, 0.68,
    0.7, 0.54, 0.77, 0.33, 0.15, 0.02, 0.5, 0.87, 0.74, 0.77, 0.55, 0.82, 0.17, 0.08, 0.67, 0.78, 0.71, 0.69, 0.84, 0.48, 0.51, 0.43, 0.68,
    0.61, 0.36, 0.51, 0.23,
  ],
};

export type Narrator = { id: string; name: string; genre: string; voice: string; sample: string };

export const NARRATORS: Narrator[] = [
  {
    id: "riot",
    name: "The Riot",
    genre: "Comedy",
    voice: "A straight recap, with the stakes wildly inflated.",
    sample: "And an exceptional tolerance for alcohol. The résumé ends there. That is the final qualification.",
  },
  {
    id: "descent",
    name: "Descent",
    genre: "Horror, thriller",
    voice: "Present tense. The room is the evidence.",
    sample: "The bed is empty. He is on his feet. He does not remember standing.",
  },
  {
    id: "witness",
    name: "The Witness",
    genre: "Romance, drama",
    voice: "Calm. Notices what everyone else walked past.",
    sample: "He hopes the day the boy has to know never comes. The boy flinches back, eyes glistening.",
  },
  {
    id: "ghost",
    name: "The Ghost",
    genre: "Action, survival",
    voice: "Cold and precise. Says less than what happened.",
    sample: "Third alley. Still hearing footsteps. The gap is closing.",
  },
  {
    id: "herald",
    name: "The Herald",
    genre: "Power fantasy, leveling",
    voice: "Builds to the moment, then lets it land.",
    sample: "He was ranked last, out of a thousand. They kept the file as a joke. Nobody’s laughing now.",
  },
];

/** Faces the cast registry found and named on its own. */
export const CAST = [
  { id: "davina", name: "Davina", faces: 4 },
  { id: "angelini", name: "Mr. Angelini", faces: 4 },
  { id: "mikey", name: "Mikey", faces: 4 },
  { id: "nico", name: "Nico", faces: 4 },
  { id: "val", name: "Val", faces: 3 },
];

/** Open threads from the app's story memory, the kind a callback pays off later. */
export const HOOKS = [
  "Who is the masked man who left the blood-stained teddy bear?",
  "How does a four-year-old have access to secure transit coordinates?",
  "What does Mr. Angelini owe Babushka Yakovlevna?",
];

export const COMPARE = {
  cols: [
    { name: "By hand", sub: "ChatGPT, a voice app, CapCut" },
    { name: "Hire an editor", sub: "freelance marketplaces" },
    { name: "AI recap sites", sub: "MagaRecap, RecapManga, FluxNote" },
  ],
  rows: [
    {
      k: "Time per chapter",
      v: ["Hours of cutting, writing, recording, editing", "About a day, waiting on someone else", "Minutes"],
      us: "Minutes, fully automatic",
    },
    {
      k: "What you pay",
      v: ["Your evening, plus subscriptions", "$5 to $40 a video", "$12 to $140 a month, posting or not"],
      us: "About $0.20 a chapter, only for what you run",
    },
    { k: "Chapter limit", v: ["Your stamina", "Their schedule", "20 to 290 a month, by plan"], us: "None" },
    { k: "Pick your own AI model", v: ["Yes", "No", "No"], us: "Any model, per step" },
    { k: "Uses the real panels", v: ["Yes", "Yes", "FluxNote makes new art"], us: "Yes" },
    {
      k: "Knows the cast across chapters",
      v: ["If you remember", "Depends on the editor", "Speaker tags within one chapter"],
      us: "Faces and story, every chapter",
    },
    { k: "Where your files live", v: ["Your computer", "Sent to a stranger", "Their servers"], us: "Your computer" },
  ],
};

export const FAQ: { q: string; a: string }[] = [
  {
    q: "How do I get into the beta?",
    a: "Fill in the one-minute form. We let testers in a small batch at a time and email you when it's your turn, with a download link.",
  },
  {
    q: "What does “bring your own model” mean?",
    a: "You paste in an API key from OpenRouter, Gemini or Sarvam and choose which model does each step. The provider bills you for what you use, around 20 cents a chapter. There's no chapter limit on our side.",
  },
  {
    q: "Do I need a powerful computer?",
    a: "No. Panel extraction, face matching and the English voice run on an ordinary laptop. A faster computer just finishes sooner.",
  },
  {
    q: "Where do the chapters come from?",
    a: "MangaDex and Webtoons are built into the app. Search a series, follow it, and new chapters show up in your library as they're released.",
  },
  {
    q: "Can I change what the narrator says?",
    a: "Yes. Every line is editable. When you change one, only that line is voiced again and the video updates.",
  },
  { q: "Does it narrate in Hindi?", a: "Yes. Narrator writes the narration in Hindi and voices it with a Hindi voice." },
  {
    q: "Do you see my chapters or videos?",
    a: "No. Your chapters, narration and videos stay on your computer. We count usage, like how many chapters you ran and which models you picked, and never the content.",
  },
  { q: "Who owns the videos I make?", a: "You do. Make sure you have the right to use the chapters you narrate." },
];

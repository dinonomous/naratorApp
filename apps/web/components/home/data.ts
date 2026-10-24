// Everything the homepage shows is real output of the desktop app (docs/HOMEPAGE.md §7):
// clip captions are the narration rows, timed the way video/srt.ts times subtitles, so
// they line up with the voice.

export type Cue = { start: number; end: number; text: string };

/**
 * 24 s of the rendered video of Pepper&Carrot ch. 1 ("The Fight", relaid as a vertical strip): panels 5-11, from a panel
 * boundary to a panel boundary. Picked so the strip moves within 2 s and no panel holds longer than 6 s.
 * Times are the app's own subtitle export (video/srt.ts), which is the clip plan the render follows.
 */
export const HERO = {
  src: "/home/hero.mp4",
  poster: "/home/hero.jpg",
  cues: [
    { start: 0.18, end: 1.66, text: "Before Pepper can turn," },
    { start: 1.66, end: 7.16, text: "the older witch drives a pillar of golden flame straight down and knocks her clean off her broom." },
    { start: 7.34, end: 9.14, text: "Falling, Pepper sets her jaw" },
    { start: 9.14, end: 10.56, text: "and shouts a shielding spell," },
    { start: 10.56, end: 15.22, text: "and a dome of force catches the fire around her, Carrot cowering at her side." },
    { start: 15.22, end: 18.19, text: "Then she bursts out of it, yelling for Plan 7-B," },
    { start: 18.19, end: 23.78, text: "and Carrot dives in with a wand in his teeth while she casts the follow-up. Jpegus Qualitis." },
  ] satisfies Cue[],
};

/**
 * The same chapter's raw strip from panel 5 on, with more strip below panel 11 so the column never runs into blank
 * (800 px wide, saved at half size), with the boxes the chunk stage
 * detected, as % of the crop. Box i is the panel narrated by HERO.cues[i].
 */
export const STRIP = {
  src: "/home/strip.webp",
  width: 400,
  height: 2879,
  boxes: [
    { top: 0.69, height: 3.54 },
    { top: 6.01, height: 13.72 },
    { top: 21.71, height: 16.45 },
    { top: 40.05, height: 15.07 },
    { top: 56.89, height: 5.49 },
    { top: 63.79, height: 3.68 },
    { top: 69.38, height: 4.57 },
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
      "A detection model built for webtoon and manga layouts cuts the whole chapter into clean panels in reading order, borderless and slanted ones included. Each one is then framed for widescreen, with no edge cutting through a speech bubble.",
    note: "Want a different cut? You can check and adjust any panel.",
    media: { kind: "video", src: "/home/step-2-panels.mp4", poster: "/home/step-2-panels.jpg" },
    tint: "var(--chunk-bg)",
  },
  {
    n: 3,
    title: "Automatic cast registry",
    pitch:
      "Every face is matched against the series’ own cast registry, so no one is forgotten and nobody is “the man” for forty chapters. Names come from the registry, never from a guess.",
    note: "Not sure who someone is? It asks you once, instead of guessing.",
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

/** Step 5's render demo (Pepper&Carrot ch. 2): the clip's real loudness (96 buckets, sqrt-scaled) and a 6-frame filmstrip. */
export const RENDER = {
  src: "/home/render.mp4",
  poster: "/home/render.jpg",
  filmstrip: "/home/render-strip.webp",
  cues: [
    { start: 0.22, end: 5.65, text: "She crouches down to scold him, hand on his ash-covered head, telling him he looks hideous." },
    { start: 5.65, end: 9.35, text: "And then she stops. You look hideous. Something about that just clicked." },
    { start: 9.35, end: 13.62, text: "The appearance, of course. She's got it, and Carrot gets drafted on the spot." },
  ] satisfies Cue[],
  peaks: [
    0.08, 0, 0.41, 0.66, 0.94, 0.57, 0.61, 0.93, 0.7, 0.49, 0.72, 0.95, 0.54, 0.41, 0.15, 0.02, 0.04, 0.82, 0.84, 0.84, 0.76, 0.62, 0.76,
    0.4, 0.76, 0.64, 0.82, 0.73, 0.29, 0.07, 0.74, 0.9, 0.77, 0.75, 0.74, 0.26, 0.8, 0.55, 0.26, 0.19, 0.49, 0.79, 0.55, 0.41, 0.98, 0.61,
    0.28, 0.08, 0.51, 0.82, 0.3, 0.91, 0.51, 0.26, 0.09, 0.16, 0.95, 0.64, 0.73, 0.62, 0.64, 0.55, 0.21, 0.64, 0.69, 0.11, 0.49, 0.84, 0.73,
    0.91, 0.65, 0.5, 0.65, 0.6, 0.34, 0.07, 0.04, 0.16, 0.7, 0.75, 1, 0.75, 0.57, 0.48, 0.9, 0.57, 0.73, 0.28, 0.81, 0.57, 0.59, 0.64, 0.46,
    0.63, 0.67, 0.19,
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

/** Faces the cast registry matched across chapters (Pepper named by the model, Cayenne and Thyme named once by hand). */
export const CAST = [
  { id: "pepper", name: "Pepper", faces: 4 },
  { id: "cayenne", name: "Cayenne", faces: 4 },
  { id: "thyme", name: "Thyme", faces: 4 },
];

/** Threads the story memory opened and later paid off (Pepper&Carrot ch. 2 and 3, the app's own hook tags). */
export const HOOKS = [
  "What idea did Pepper just get from seeing Carrot look hideous?",
  "What does Pepper's spell really do, if it doesn't make the swords stronger?",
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
    { k: "Pick your own AI model", v: ["Yes", "No", "No"], us: "Any model per step, or your Claude or ChatGPT plan" },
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
    q: "Can I use my Claude or ChatGPT subscription?",
    a: "Yes, through Claude Code or Codex. Connect it from Settings in one click, then ask it to run a chapter. Reading the panels and writing the script go through your agent's plan instead of an API key. The voice and the video render on your computer as always.",
  },
  {
    q: "Will the speech bubbles show in the video?",
    a: "Only if you want them. Turn on text removal for a series and the lettering is painted out of every frame, so viewers hear the story instead of reading it twice. You can keep the text on any single panel.",
  },
  {
    q: "Can I change the narrator's voice?",
    a: "Yes. Pick a voice or blend two, then set the speed and how long it pauses for each mood. Set one for the whole app, or give each series its own.",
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

/**
 * Text removal: the same frame before and after the app's clean stage (PP-OCRv5 detector + LaMa), from the
 * Pepper&Carrot chapters' clean cache. 16:9 crops of the video frame.
 */
export const CLEAN = [
  { id: "silence", label: "Shouts" },
  { id: "kaboom", label: "Sound effects" },
  { id: "scold", label: "Speech bubbles" },
];

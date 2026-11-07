const SPD = (s) => s;
// Short 01 v2: Kokoro am_liam (+ am_michael on tense lines), shots from each panel's video FRAME (trim_bbox), no SFX.
// at = word index (aligner split) where the shot starts. mark: 'rewind' | 'eye' are the two music drops.
export const LINES = [
  {
    text: "In ten years, this little girl wipes out hundreds of thousands of people.",
    tension: 0.35,
    speed: SPD(1.0),
    shots: [
      { p: 63, at: 0, motion: "push" },
      { p: 68, at: 6, motion: "snap", flash: true, shake: true },
    ],
    red: ["HUNDREDS", "OF", "THOUSANDS"],
  },
  {
    text: "And the guy raising her? Has no idea what he's doing.",
    tension: 0,
    speed: SPD(1.12),
    shots: [{ p: 9, at: 0, motion: "push" }],
  },
  {
    text: "Rewind. Overworked office guy dies, wakes up rich. Maids, feasts, bubble baths.",
    tension: 0,
    speed: SPD(1.3),
    mark: "rewind",
    shots: [
      { p: 31, at: 0, motion: "snap", flash: true },
      { p: 16, at: 5, motion: "push" },
      { p: 18, at: 10, motion: "snap" },
    ],
  },
  {
    text: "Can't read a single word. Living the dream.",
    tension: 0,
    speed: SPD(1.2),
    shots: [
      { p: 13, at: 0, motion: "push" },
      { p: 20, at: 5, motion: "snap" },
    ],
  },
  {
    text: "Then a maid says his last name.",
    tension: 0.05,
    speed: SPD(1.15),
    shots: [{ p: 22, at: 0, motion: "push" }],
  },
  {
    text: "Pallatio.",
    tension: 0.4,
    speed: SPD(0.9),
    shots: [{ p: 23, at: 0, motion: "snap", flash: true, shake: true }],
    red: ["PALLATIO"],
  },
  {
    text: "He knows that name. It's from the game he played for years, and the Pallatios are the first family the final bosses wipe out.",
    tension: 0.1,
    speed: SPD(1.28),
    shots: [
      { p: 28, at: 0, motion: "push" },
      { p: 34, at: 4, motion: "down" },
      { p: 36, at: 12, motion: "push" },
    ],
  },
  {
    text: "He's not the hero. He's the side villain, with a ten-year expiry date.",
    tension: 0.05,
    speed: SPD(1.2),
    shots: [{ p: 40, at: 0, motion: "pull" }],
  },
  {
    text: "So he adopts the final bosses. While they're still kids.",
    tension: 0.1,
    speed: SPD(1.15),
    shots: [
      { p: 48, at: 0, motion: "snap" },
      { p: 7, at: 6, motion: "push" },
    ],
  },
  {
    text: "Tiny problem. Zero powers.",
    tension: 0,
    speed: SPD(1.05),
    shots: [{ p: 50, at: 0, motion: "hold" }],
    red: ["ZERO", "POWERS"],
    capY: 960,
  },
  {
    text: "Boss number one: a silver-haired girl chained in a lab, strong enough to break out. She just doesn't.",
    tension: 0.2,
    speed: SPD(1.15),
    shots: [
      { p: 62, at: 0, motion: "down" },
      { p: 63, at: 10, motion: "push" },
    ],
  },
  {
    text: "The future Sin of Wrath.",
    tension: 0.45,
    speed: SPD(0.95),
    shots: [{ p: 87, at: 0, motion: "snap", flash: true, shake: true }],
    red: ["SIN", "OF", "WRATH"],
  },
  {
    text: "He leaves her there. It's not yet time, he says. He made that up.",
    tension: 0.05,
    speed: SPD(1.2),
    shots: [
      { p: 72, at: 0, motion: "push" },
      { p: 73, at: 10, motion: "hold" },
    ],
  },
  {
    text: "Then he sends her a letter. Just checking in!",
    tension: 0,
    speed: SPD(1.2),
    shots: [
      { p: 76, at: 0, motion: "push" },
      { p: 80, at: 6, motion: "push" },
    ],
  },
  {
    text: "She reads it, and her hair starts floating.",
    tension: 0.3,
    speed: SPD(1.02),
    shots: [
      { p: 94, at: 0, motion: "push" },
      { p: 96, at: 3, motion: "down" },
    ],
  },
  {
    text: "Why didn't he want me by his side?",
    tension: 0.5,
    speed: SPD(0.98),
    shots: [{ p: 98, at: 0, motion: "push" }],
  },
  {
    text: "The air turns red. His knight blurts out, he said it's not yet time!",
    tension: 0.35,
    speed: SPD(1.2),
    mark: "eye",
    shots: [
      { p: 100, at: 0, motion: "snap", flash: true, shake: true },
      { p: 99, at: 4, motion: "hold", shake: true },
      { p: 102, at: 8, motion: "hold" },
    ],
  },
  {
    text: "And she melts. Her devotion? Borders on terrifying.",
    tension: 0.25,
    speed: SPD(1.02),
    shots: [
      { p: 103, at: 0, motion: "push" },
      { p: 106, at: 3, motion: "up" },
    ],
    red: ["TERRIFYING"],
  },
  {
    text: "Meanwhile, he's asleep. One down. Four to go.",
    tension: 0,
    speed: SPD(1.12),
    shots: [
      { p: 108, at: 0, motion: "push" },
      { p: 109, at: 3, motion: "hold" },
    ],
  },
  {
    text: "Full recap's on my channel. Link in description.",
    tension: 0,
    speed: SPD(1.12),
    shots: [{ p: 7, at: 0, motion: "push" }],
    tail: 0.95,
  },
];

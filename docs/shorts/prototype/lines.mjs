// Short 01 edit decision list. Each line: what is said, which panels show (from which word), motion, SFX.
// motion: push | snap | pull | hold | down | up   crop: fractions of the panel kept {top, bottom} (0..1 from top)
// tension = Kokoro emotion-voice blend, speed = Kokoro speed. capY = caption centre (px of 1920).
export const LINES = [
  {
    text: "Ten years from now, five kids burn this kingdom to the ground.",
    tension: 0.15,
    speed: 1.12,
    shots: [{ p: 5, at: 0, motion: "snap" }],
    sfx: [{ k: "boom", at: 11 }],
  },
  {
    text: "So one guy decided to sponsor all five.",
    tension: 0.1,
    speed: 1.12,
    shots: [
      { p: 6, at: 0, motion: "push", crop: { top: 0.25, bottom: 1 } },
      { p: 7, at: 4, motion: "down", crop: { top: 0, bottom: 0.75 } },
    ],
    sfx: [
      { k: "riser", at: 3 },
      { k: "boom", at: 7 },
    ],
  },
  {
    text: "He was an office slave on seventy-eight-hour weeks. Then he woke up a rich noble who can't even read.",
    tension: 0,
    speed: 1.22,
    shots: [
      { p: 11, at: 0, motion: "push" },
      { p: 13, at: 8, motion: "snap" },
    ],
    sfx: [{ k: "whoosh", at: 8 }],
  },
  {
    text: "Until a maid says his family name. Pallatio.",
    tension: 0.1,
    speed: 1.18,
    shots: [
      { p: 22, at: 0, motion: "push" },
      { p: 23, at: 7, motion: "snap", flash: true },
    ],
    sfx: [{ k: "sting", at: 7 }],
    red: ["PALLATIO"],
  },
  {
    text: "He dives face-first into the bathwater.",
    tension: 0,
    speed: 1.2,
    shots: [{ p: 25, at: 0, motion: "down", shake: true }],
    sfx: [{ k: "splash", at: 2 }],
  },
  {
    text: "He knows that name. He's inside Psychedelia, the game he played for years,",
    tension: 0.05,
    speed: 1.2,
    shots: [
      { p: 28, at: 0, motion: "push" },
      { p: 34, at: 7, motion: "down" },
    ],
    sfx: [{ k: "chime", at: 6 }],
  },
  {
    text: "and the Pallatios are the first family the five villains wipe out.",
    tension: 0.15,
    speed: 1.2,
    shots: [{ p: 36, at: 0, motion: "down" }],
    sfx: [{ k: "thud", at: 11 }],
  },
  {
    text: "He's not the hero. He's the extra villain with a ten-year expiry date.",
    tension: 0.05,
    speed: 1.2,
    shots: [{ p: 40, at: 0, motion: "pull" }],
    sfx: [{ k: "whoosh", at: 0 }],
  },
  {
    text: "He begs to get his old job back.",
    tension: 0,
    speed: 1.15,
    shots: [{ p: 43, at: 0, motion: "push" }],
    sfx: [],
  },
  {
    text: "Then it hits him. He knows the future. Why not grab the villains while they're still kids?",
    tension: 0.05,
    speed: 1.2,
    shots: [
      { p: 47, at: 0, motion: "push" },
      { p: 48, at: 8, motion: "snap" },
    ],
    sfx: [{ k: "chime", at: 4 }],
  },
  {
    text: "One problem. Zero powers.",
    tension: 0,
    speed: 1.1,
    shots: [{ p: 50, at: 0, motion: "hold", crop: { top: 0.3, bottom: 1 } }],
    sfx: [{ k: "buzz", at: 2 }],
    red: ["ZERO", "POWERS."],
    capY: 1560,
  },
  {
    text: "His knight finds a silver-haired girl chained in a testing lab, strong enough to escape, just sitting there.",
    tension: 0.2,
    speed: 1.15,
    shots: [
      { p: 62, at: 0, motion: "push" },
      { p: 63, at: 11, motion: "push", crop: { top: 0.15, bottom: 0.85 } },
    ],
    sfx: [{ k: "riser", at: 9 }],
    music: "dark",
  },
  {
    text: "The future Sin of Wrath.",
    tension: 0.3,
    speed: 1.0,
    shots: [{ p: 68, at: 0, motion: "snap", flash: true, shake: true }],
    sfx: [{ k: "boom", at: 2 }],
    red: ["SIN", "OF", "WRATH."],
  },
  {
    text: "He leaves her there and says, mysteriously, it's not yet time. He's making it up.",
    tension: 0.05,
    speed: 1.15,
    shots: [{ p: 72, at: 0, motion: "push", crop: { top: 0.2, bottom: 1 } }],
    sfx: [{ k: "sting", at: 5 }],
  },
  {
    text: "Then he sends her a letter. Just checking in.",
    tension: 0,
    speed: 1.15,
    shots: [
      { p: 76, at: 0, motion: "push" },
      { p: 78, at: 6, motion: "down" },
    ],
    sfx: [{ k: "whoosh", at: 6 }],
  },
  {
    text: "She reads it, and her hair starts to rise. Why didn't he want me by his side?",
    tension: 0.25,
    speed: 1.08,
    shots: [
      { p: 96, at: 0, motion: "push", crop: { top: 0.3, bottom: 1 } },
      { p: 98, at: 9, motion: "up" },
    ],
    sfx: [{ k: "riser", at: 3 }],
    capY: 1500,
  },
  {
    text: "Crimson mana floods the yard. His knight can't move.",
    tension: 0.3,
    speed: 1.12,
    shots: [
      {
        p: 99,
        at: 0,
        motion: "hold",
        shake: true,
        crop: { top: 0.3, bottom: 0.92 },
      },
      { p: 100, at: 5, motion: "snap", flash: true },
    ],
    sfx: [
      { k: "whoosh", at: 0 },
      { k: "boom", at: 5 },
    ],
  },
  {
    text: "So he blurts the only line he's got. It's not yet time!",
    tension: 0.1,
    speed: 1.2,
    shots: [
      { p: 101, at: 0, motion: "push", crop: { top: 0.35, bottom: 1 } },
      { p: 102, at: 8, motion: "hold", crop: { top: 0.45, bottom: 1 } },
    ],
    sfx: [],
    musicCutAt: 8,
  },
  {
    text: "And she melts. To her, that letter is a secret promise. Her devotion borders on terrifying.",
    tension: 0.15,
    speed: 1.12,
    shots: [
      { p: 103, at: 0, motion: "push", crop: { top: 0.3, bottom: 1 } },
      { p: 106, at: 11, motion: "up" },
    ],
    sfx: [{ k: "heartbeat", at: 15 }],
    red: ["TERRIFYING."],
  },
  {
    text: "Meanwhile he sleeps like a happy housecat. One down, four to go.",
    tension: 0,
    speed: 1.15,
    shots: [
      { p: 108, at: 0, motion: "push" },
      { p: 109, at: 7, motion: "hold" },
    ],
    sfx: [{ k: "pop", at: 6 }],
  },
  {
    text: "The name is Raising Villains the Right Way.",
    tension: 0.1,
    speed: 1.05,
    shots: [
      { p: "cover", at: 0, motion: "push", crop: { top: 0.06, bottom: 1 } },
    ],
    capY: 330,
    sfx: [{ k: "boom", at: 3 }],
    tail: 1.4,
  },
];

// Short 02: "He accidentally conquered the underworld" — one throughline across ch1, 8, 9, 18, 26, 37, 38.
// Shape of the references: open on the climax, rewind, then a chain of causes back up to it and past it.
// Panel ids are `<chapter>_<panel_index>`; every shot is that panel's video frame. No SFX. No series name.
export const LINES = [
  // HOOK (ch37): the climax first
  {
    text: "As of yesterday, this guy runs an entire kingdom's underworld.",
    tension: 0.3,
    speed: 1.0,
    shots: [
      { p: "37_78", at: 0, motion: "push" },
      { p: "4_29", at: 3, motion: "snap", flash: true },
    ],
    red: ["UNDERWORLD"],
  },
  {
    text: "He found out from a congratulations call.",
    tension: 0,
    speed: 1.05,
    shots: [{ p: "37_76", at: 0, motion: "push" }],
  },
  {
    text: "All he ever wanted was to be a lazy noble.",
    tension: 0,
    speed: 1.05,
    shots: [{ p: "37_87", at: 0, motion: "push" }],
  },

  // REWIND (ch1)
  {
    text: "Rewind. He woke up inside his favorite game, as a side villain who dies in ten years.",
    tension: 0,
    speed: 1.12,
    mark: "rewind",
    shots: [
      { p: "1_31", at: 0, motion: "snap", flash: true },
      { p: "1_40", at: 6, motion: "pull" },
    ],
  },
  {
    text: "So he secretly sponsored the five orphans who grow up to destroy the world.",
    tension: 0.15,
    speed: 1.08,
    shots: [{ p: "1_7", at: 0, motion: "push" }],
  },

  // ch8–9: the letters
  {
    text: "Years later, he mails each of them a sweet goodbye letter.",
    tension: 0,
    speed: 1.1,
    shots: [
      { p: "8_86", at: 0, motion: "push" },
      { p: "8_104", at: 5, motion: "snap" },
    ],
  },
  {
    text: "They read it as orders.",
    tension: 0.4,
    speed: 0.95,
    gapBefore: 0.25,
    shots: [{ p: "8_107", at: 0, motion: "snap", flash: true, shake: true }],
    red: ["ORDERS"],
  },
  {
    text: "And a secret army marches out in his name.",
    tension: 0.25,
    speed: 1.05,
    shots: [
      { p: "9_22", at: 0, motion: "push" },
      { p: "9_23", at: 4, motion: "push" },
    ],
  },

  // ch18: the shrug
  {
    text: "Two nobles who mocked him come crawling back.",
    tension: 0,
    speed: 1.1,
    shots: [
      { p: "18_11", at: 0, motion: "push" },
      { p: "18_30", at: 5, motion: "hold" },
    ],
  },
  {
    text: "He shrugs. They hear a death sentence.",
    tension: 0.15,
    speed: 1.05,
    shots: [
      { p: "18_34", at: 0, motion: "snap" },
      { p: "18_35", at: 2, motion: "push" },
    ],
    red: ["DEATH", "SENTENCE"],
  },

  // ch26: the throwaway line
  {
    text: "Then, to dodge an awkward chat, he says one throwaway line.",
    tension: 0,
    speed: 1.12,
    shots: [
      { p: "26_25", at: 0, motion: "push" },
      { p: "26_24", at: 6, motion: "hold" },
    ],
  },
  {
    text: "I'll start with sweeping up the underworld.",
    tension: 0.2,
    speed: 1.0,
    gapBefore: 0.2,
    shots: [
      { p: "26_27", at: 0, motion: "push" },
      { p: "26_28", at: 5, motion: "push" },
    ],
  },

  // ch37: they took it literally
  {
    text: "They took it literally.",
    tension: 0.3,
    speed: 1.0,
    gapBefore: 0.2,
    shots: [{ p: "37_80", at: 0, motion: "snap", flash: true }],
  },
  {
    text: "Then his ally asks, so, is the king next?",
    tension: 0.2,
    speed: 1.05,
    shots: [{ p: "37_85", at: 0, motion: "push" }],
    red: ["KING"],
  },
  {
    text: "He says absolutely not.",
    tension: 0,
    speed: 1.0,
    shots: [{ p: "37_88", at: 0, motion: "hold" }],
  },
  {
    text: "Then a royal summons arrives. He's sure he's in trouble.",
    tension: 0.15,
    speed: 1.08,
    shots: [
      { p: "37_89", at: 0, motion: "push" },
      { p: "37_92", at: 5, motion: "push" },
    ],
  },

  // ch38: the payoff (drop 2)
  {
    text: "Instead, the queen makes him a Marquis.",
    tension: 0.3,
    speed: 1.0,
    mark: "eye",
    shots: [
      { p: "38_91", at: 0, motion: "snap", flash: true },
      { p: "38_94", at: 4, motion: "snap", shake: true },
    ],
    red: ["MARQUIS"],
  },
  {
    text: "Now half the nobility follows him around, and he still has no idea why.",
    tension: 0,
    speed: 1.08,
    shots: [{ p: "38_83", at: 0, motion: "push" }],
  },
  {
    text: "Full recap's on my channel. Link in description.",
    tension: 0,
    speed: 1.08,
    shots: [{ p: "8_90", at: 0, motion: "down" }],
    tail: 1.0,
  },
];

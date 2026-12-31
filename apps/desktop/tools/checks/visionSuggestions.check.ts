import assert from 'assert'
import {
  buildVisionSuggestions,
  listChapterCharacters,
  parseDialogue,
  parseDialogueLine,
  rewriteDialogueSpeakers,
  splitDialogueSentences,
  suggestedAnswer,
  visionLineChanges,
  type VisionPanelInput,
} from '../../main/features/labelling/visionSuggestions'
import type { Speaker } from '../../main/features/labelling/speakers'

// Dialogue parsing and speaker-prefix rewriting (used to keep only the speaker names in vision_results correct).
assert.deepEqual(parseDialogueLine('Rhea: "Get up."'), { speakerName: 'Rhea', thought: false, text: 'Get up.' })
assert.deepEqual(parseDialogueLine('Rhea (thinking): "He knew."'), {
  speakerName: 'Rhea',
  thought: true,
  text: 'He knew.',
})
assert.deepEqual(parseDialogueLine('Off-panel: "Run!"'), { speakerName: 'Off-panel', thought: false, text: 'Run!' })
assert.deepEqual(parseDialogueLine('Narrator: "Later."'), { speakerName: 'Narrator', thought: false, text: 'Later.' })
assert.deepEqual(parseDialogueLine('Caption: "Days before."'), { speakerName: 'Caption', thought: false, text: 'Days before.' })
assert.deepEqual(parseDialogueLine('System: "Quest complete."'), { speakerName: 'System', thought: false, text: 'Quest complete.' })
assert.deepEqual(parseDialogueLine('plain prose'), { speakerName: null, thought: false, text: 'plain prose' })
assert.equal(parseDialogue(null).length, 0)
assert.equal(parseDialogue('\n\n').length, 0)
assert.deepEqual(parseDialogue('Rhea: "One."\n\nOff-panel: "Two."'), [
  { speakerName: 'Rhea', thought: false, text: 'One.' },
  { speakerName: 'Off-panel', thought: false, text: 'Two.' },
])
assert.deepEqual(splitDialogueSentences('We informed Venice of the attack. They could send backup?'), [
  'We informed Venice of the attack.',
  'They could send backup?',
])
assert.deepEqual(splitDialogueSentences('Wait... what?'), ['Wait... what?'])

const raw = 'Rhea: "He said: no."\r\n\r\nNarrator: "Later."\r\nOff-panel: "Run!"'
const next = rewriteDialogueSpeakers(raw, [{ speaker: 'Mira', thought: true }, { speaker: null, thought: false }, null])
assert.equal(
  next,
  'Mira (thinking): "He said: no."\r\n\r\nNarrator: "Later."\r\nOff-panel: "Run!"',
  'only the mapped speaker prefix changes; other lines keep their bytes',
)
assert.equal(rewriteDialogueSpeakers(raw, [null, null, null]), raw, 'no changes returns the original string')
assert.equal(rewriteDialogueSpeakers(raw, [null, null]), raw, 'line-count mismatch leaves the dialogue untouched')
assert.equal(
  rewriteDialogueSpeakers('Rhea (thinking): "Hm."', [{ speaker: null, thought: false }]),
  'Rhea: "Hm."',
  'null speaker keeps the name and clears only the thought suffix',
)
assert.equal(
  rewriteDialogueSpeakers('Rhea: "Hm."', [{ speaker: 'Narrator', thought: true }]),
  'Narrator: "Hm."',
  'narration is never marked as a thought',
)

// Suggestions from existing stored facts, including previous/next-panel nearest-occurrence borrowing.
const bubble = (id: number, y: number) => ({ id, x1: 10, y1: y, x2: 100, y2: y + 30 })
const face = (id: number, label: string | null, x = 200) => ({ id, x1: x, y1: 10, x2: x + 50, y2: 60, label })
const panels: VisionPanelInput[] = [
  {
    panelId: 1,
    panelIndex: 1,
    panelWidth: 300,
    panelHeight: 600,
    bubbles: [],
    faces: [face(11, 'Mira')],
    dialogue: null,
    model: null,
  },
  {
    panelId: 2,
    panelIndex: 2,
    panelWidth: 300,
    panelHeight: 600,
    bubbles: [
      bubble(25, 400), // line 5 (last)
      bubble(21, 0), // line 1
      bubble(24, 300), // line 4
      bubble(22, 100), // line 2
      bubble(23, 200), // line 3
    ],
    faces: [face(21, 'Rhea', 180), face(22, '#3', 100)],
    dialogue: ['Rhea: "Here."', 'Mira: "There."', 'Mira (thinking): "Wait."', 'Off-panel: "Run!"', 'Narrator: "Later."'].join('\n'),
    model: 'vision-test',
  },
  {
    panelId: 3,
    panelIndex: 3,
    panelWidth: 300,
    panelHeight: 600,
    bubbles: [],
    faces: [face(31, 'Mira')],
    dialogue: null,
    model: null,
  },
  {
    panelId: 4,
    panelIndex: 4,
    panelWidth: 300,
    panelHeight: 600,
    bubbles: [],
    faces: [face(41, 'Zed')],
    dialogue: null,
    model: null,
  },
  {
    panelId: 5,
    panelIndex: 5,
    panelWidth: 300,
    panelHeight: 600,
    bubbles: [bubble(51, 0)],
    faces: [],
    dialogue: 'Zed: "Yo."',
    model: 'vision-test',
  },
  {
    panelId: 6,
    panelIndex: 6,
    panelWidth: 300,
    panelHeight: 600,
    bubbles: [bubble(61, 0)],
    faces: [],
    dialogue: 'Someone: "Boo."',
    model: 'vision-test',
  },
  {
    panelId: 7,
    panelIndex: 7,
    panelWidth: 300,
    panelHeight: 600,
    bubbles: [bubble(71, 0)],
    faces: [],
    dialogue: 'First: "One."\nSecond: "Two."',
    model: 'vision-test',
  },
]
const suggestions = buildVisionSuggestions(panels)
const p2 = suggestions.get(2)!
assert.equal(p2.aligned, true)
assert.equal(p2.lineCount, 5)
assert.equal(p2.bubbleCount, 5)
assert.equal(p2.model, 'vision-test')
assert.deepEqual(
  p2.lines.map((l) => l.bubbleId),
  [21, 22, 23, 24, 25],
  'lines map to bubbles in reading order regardless of detection row order',
)
assert.deepEqual(p2.faceLabels, [
  { id: 21, label: 'Rhea' },
  { id: 22, label: '#3' },
])
assert.deepEqual([p2.lines[0].kind, p2.lines[0].faceId, p2.lines[0].faceName, p2.lines[0].thought], ['face', 21, 'Rhea', false])
assert.deepEqual(
  [p2.lines[1].kind, p2.lines[1].faceId, p2.lines[1].borrowed?.panelId, p2.lines[1].borrowed?.faceId],
  ['face', undefined, 1, 11],
  'absent Mira borrows the nearest occurrence, previous panel on a tie',
)
assert.deepEqual([p2.lines[2].kind, p2.lines[2].thought, p2.lines[2].borrowed?.panelId], ['face', true, 1])
assert.equal(p2.lines[3].kind, 'offscreen')
assert.equal(p2.lines[4].kind, 'narration')
assert.equal(suggestions.get(5)!.lines[0].borrowed?.panelId, 4, 'also borrows from the next panel when that is the occurrence')
assert.equal(suggestions.get(6)!.lines[0].kind, 'unresolved')
const p7 = suggestions.get(7)!
assert.equal(p7.aligned, false)
assert.equal(p7.lineCount, 2)
assert.equal(p7.bubbleCount, 1)
assert.ok(
  p7.lines.every((l) => l.bubbleId === undefined),
  'mismatched panels do not map lines to bubbles',
)

// Pre-fill answers: local face, narration, else offscreen (a borrowed name has no face box in this panel).
assert.deepEqual(suggestedAnswer(p2.lines[0]), { kind: 'face', faceId: 21, thought: false })
assert.deepEqual(suggestedAnswer(p2.lines[1]), { kind: 'offscreen', faceId: null, thought: false })
assert.deepEqual(suggestedAnswer(p2.lines[2]), { kind: 'offscreen', faceId: null, thought: true })
assert.deepEqual(suggestedAnswer(p2.lines[3]), { kind: 'offscreen', faceId: null, thought: false })
assert.deepEqual(suggestedAnswer(p2.lines[4]), { kind: 'narration', faceId: null, thought: false })

const line = (i: number) => p2.lines[i].bubbleId!
const answers = new Map<number, Speaker>([
  [line(0), { kind: 'face', faceId: 22, thought: false }], // Rhea -> #3
  [line(1), { kind: 'offscreen', faceId: null, thought: false }], // borrowed Mira left as-is
  [line(2), { kind: 'offscreen', faceId: null, thought: false }], // borrowed Mira's thought toggled off
  [line(3), { kind: 'narration', faceId: null, thought: false }], // Off-panel -> narration
  [line(4), { kind: 'offscreen', faceId: null, thought: true }], // Narrator -> Off-panel (thinking)
])
const changes = visionLineChanges(p2, (bubbleId) => answers.get(bubbleId))
assert.deepEqual(changes, [
  { line: 0, speaker: '#3', thought: false },
  { line: 2, speaker: null, thought: false },
  { line: 3, speaker: 'Narrator', thought: false },
  { line: 4, speaker: 'Off-panel', thought: true },
])
assert.deepEqual(
  visionLineChanges(p7, () => ({ kind: 'face', faceId: 22, thought: false })),
  [],
  'misaligned panels never rewrite dialogue',
)

const replacements = p2.lines.map(() => null) as ({ speaker: string | null; thought: boolean } | null)[]
for (const change of changes) replacements[change.line] = { speaker: change.speaker, thought: change.thought }
assert.equal(
  rewriteDialogueSpeakers(p2.rawDialogue, replacements),
  ['#3: "Here."', 'Mira: "There."', 'Mira: "Wait."', 'Narrator: "Run!"', 'Off-panel (thinking): "Later."'].join('\n'),
)

// A Vision line that merged two bubbles of one speaker still maps when its sentences match the bubble count.
const merged = buildVisionSuggestions([
  {
    panelId: 8,
    panelIndex: 8,
    panelWidth: 700,
    panelHeight: 1700,
    bubbles: [bubble(82, 233), bubble(81, 0), bubble(83, 1300)],
    faces: [face(81, 'Julia', 118), face(82, 'antony', 230)],
    dialogue: 'Julia: "We informed Venice of the attack. They could send backup?"\nantony: "It won\'t be fas enough."',
    model: 'vision-test',
  },
]).get(8)!
assert.equal(merged.aligned, true)
assert.deepEqual(
  merged.lines.map((l) => [l.lineIndex, l.bubbleId, l.speakerName, l.text]),
  [
    [0, 81, 'Julia', 'We informed Venice of the attack.'],
    [0, 82, 'Julia', 'They could send backup?'],
    [1, 83, 'antony', "It won't be fas enough."],
  ],
)
const mergedUnchanged = visionLineChanges(merged, (bubbleId) => suggestedAnswer(merged.lines.find((l) => l.bubbleId === bubbleId)!))
assert.deepEqual(mergedUnchanged, [])
const mergedOneChanged = visionLineChanges(merged, (bubbleId) =>
  bubbleId === 82 ? { kind: 'face', faceId: 82, thought: false } : suggestedAnswer(merged.lines.find((l) => l.bubbleId === bubbleId)!),
)
assert.deepEqual(mergedOneChanged, [], 'one of two bubbles changed from a shared stored line: leave that line alone')
const mergedBothChanged = visionLineChanges(merged, (bubbleId) =>
  bubbleId === 83
    ? suggestedAnswer(merged.lines.find((l) => l.bubbleId === bubbleId)!)
    : { kind: 'narration', faceId: null, thought: false },
)
assert.deepEqual(mergedBothChanged, [{ line: 0, speaker: 'Narrator', thought: false }])

// Cross-panel correction: override a wrong off-panel speaker with another chapter character.
assert.deepEqual(listChapterCharacters(panels), [
  { name: '#3', panelIndexes: [2] },
  { name: 'Mira', panelIndexes: [1, 3] },
  { name: 'Rhea', panelIndexes: [2] },
  { name: 'Zed', panelIndexes: [4] },
])
const borrowedBubble = p2.lines[1].bubbleId!
const borrowedAnswer: Speaker = { kind: 'offscreen', faceId: null, thought: false }
assert.deepEqual(
  visionLineChanges(
    p2,
    (bubbleId) => (bubbleId === borrowedBubble ? borrowedAnswer : undefined),
    () => 'Zed',
  ),
  [{ line: 1, speaker: 'Zed', thought: false }],
  'a chosen cross-panel character replaces the wrong Vision speaker name',
)
assert.deepEqual(
  visionLineChanges(
    p2,
    (bubbleId) => (bubbleId === borrowedBubble ? borrowedAnswer : undefined),
    () => 'Mira',
  ),
  [],
  'choosing the same character Vision already named leaves the line untouched',
)

console.log('visionSuggestions.check.ts: all assertions passed')

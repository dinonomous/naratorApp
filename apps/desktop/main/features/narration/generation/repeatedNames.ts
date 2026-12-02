/**
 * The listener check on one batch of narrate's prose: is a person named, or described in the same words, again and
 * again where he, she or a role would be just as clear? Prompt rules alone kept losing to the facts, where every
 * dialogue line starts with its speaker's name, so this is checked in code and a failing batch is sent back once
 * (phases.ts narrate).
 *
 * It only flags repetition that has nobody else in between: naming a speaker when the turn passes to someone else
 * is what keeps a conversation clear by ear, and is never flagged.
 *
 * Pure: tools/checks/repeatedNames.check.ts runs it under plain node.
 */
// Relative, not ~/: tools/checks run this under plain node.
import { DEFAULT_LANGUAGE, getLanguage } from '../../../shared/language'
import { splitSentences } from '../../../shared/language/text'

/** Words that open a name but are not the name ("Mr. Angelini" is mentioned as "Angelini"). */
const TITLES = new Set([
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'sir',
  'lady',
  'lord',
  'king',
  'queen',
  'prince',
  'princess',
  'duke',
  'master',
  'young',
])
/** Words a description phrase never contains: "the man who", "the door of" are grammar, not a description. */
const FILLER = new Set([
  'who',
  'which',
  'that',
  'of',
  'and',
  'or',
  'to',
  'in',
  'on',
  'at',
  'with',
  'from',
  'for',
  'is',
  'was',
  'as',
  'by',
  'but',
  'so',
  'his',
  'her',
  'their',
  'its',
  'a',
  'an',
  'the',
])

/** How many sentences a person may fill out of a run of four before it reads as a name said over and over. */
const DENSE = { hits: 3, window: 4 }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A speaker label that is a description, not a name ("The knight", "Old man"): never counted as a person. */
const NOT_A_NAME = new Set([
  'the',
  'a',
  'an',
  'old',
  'man',
  'woman',
  'boy',
  'girl',
  'someone',
  'voice',
  'everyone',
  'all',
  'crowd',
  'father',
  'mother',
])

const capitalise = (w: string) => w.charAt(0).toUpperCase() + w.slice(1)

/**
 * The forms a person is said by: the full name, its first real word, and a nickname in brackets ("Valentine (Val)"
 * is said as Val). Cast rows are stored as typed ("bremerton", "mr. angelini"), so words are capitalised first.
 */
function forms(name: string): string[] {
  const nickname = name.match(/\(([^)]+)\)/)?.[1] ?? ''
  const out: string[] = []
  for (const part of [name.replace(/\([^)]*\)/g, ' '), nickname]) {
    const words = part.trim().split(/\s+/).filter(Boolean).map(capitalise)
    if (!words.length || words.some((w) => NOT_A_NAME.has(w.toLowerCase()) || !/^\p{Lu}/u.test(w))) continue
    out.push(words.join(' '), words.find((w) => !TITLES.has(w.toLowerCase().replace(/\.$/, ''))) ?? '')
  }
  return [...new Set(out)].filter((f) => f.length >= 2)
}

/**
 * What may come before a sentence's subject: nothing, an opening clause ending in a comma ("Meanwhile, out on the
 * road, Evan yawns") or a joining word ("Then Katya stops"). Anything else ("The mage left without bidding Alan")
 * means the sentence is about someone the check cannot see.
 */
const BEFORE_SUBJECT = /^(?:\s*(?:then|and|but|so|still|now|finally|meanwhile|later|instead|even|only|just|yet)\b)*\s*$|,\s*$/i
const PRONOUN = /\b(he|she|they|him|her|his|their|it)\b/i
/** A clause handing the sentence to someone unnamed ("…, and the superior answers"): a pronoun after it would be ambiguous. */
const OTHER_CLAUSE = /(?:[,;]\s*(?:and|but|while|as|until|so)|\s(?:while|as|until))\s+(?:the|a|an|he|she|they|his|her|their)\b/i

interface SentencePeople {
  /** Every person the sentence names. */
  named: Set<number>
  /** The person the sentence opens on (its subject), or -1. */
  subject: number
  /** The sentence also gives a clause to someone the check cannot name. */
  otherClause: boolean
  /** A sentence opening on an unnamed person by role ("The superior sneers"): that role word, else empty. */
  role: Set<string>
}

const OPENER = '(?:(?:then|and|but|so|still|now|finally|meanwhile|later|instead|even|only|just|yet)\\s+)*'
/** "The superior keeps shouting", "Then the superior asks": the word after the opening "the" is the role. */
const ROLE_SUBJECT = new RegExp(`^\\s*${OPENER}the ([a-z]+(?:-[a-z]+)*)`, 'i')
/** Openings that are a time or a count, not a person ("The next morning", "The two of them"). */
const NOT_A_ROLE = new Set([
  'next',
  'same',
  'other',
  'whole',
  'first',
  'last',
  'following',
  'rest',
  'two',
  'three',
  'only',
  'moment',
  'day',
  'night',
])

/** For each sentence, who it names and who it is about. A span claimed by a longer name is not claimed again. */
function mentions(sentences: string[], people: string[]): SentencePeople[] {
  const patterns = people
    .flatMap((p, i) => forms(p).map((f) => ({ i, f })))
    .sort((a, b) => b.f.length - a.f.length)
    .map(({ i, f }) => ({ i, re: new RegExp(`(?<![\\p{L}])${escape(f)}(?![\\p{L}])`, 'gu') }))
  return sentences.map((s) => {
    let rest = s
    const first = new Map<number, number>()
    for (const { i, re } of patterns) {
      rest = rest.replace(re, (m, offset: number) => {
        if (!first.has(i) || offset < first.get(i)!) first.set(i, offset)
        return ' '.repeat(m.length)
      })
    }
    const [lead] = [...first].sort((x, y) => x[1] - y[1])
    const before = lead ? s.slice(0, lead[1]) : ''
    const opensOnThem = lead && BEFORE_SUBJECT.test(before) && !PRONOUN.test(before)
    const subject = opensOnThem ? lead[0] : -1
    const word = subject === -1 ? s.match(ROLE_SUBJECT)?.[1].toLowerCase() : undefined
    const role = new Set(word && !NOT_A_ROLE.has(word) ? [word] : [])
    return { named: new Set(first.keys()), subject, otherClause: OTHER_CLAUSE.test(s), role }
  })
}

/** The speakers vision labelled in a batch's dialogue ("Davina:", "Val (thinking):"), minus the non-people labels. */
export function speakerNames(dialogues: string[]): string[] {
  const out = new Set<string>()
  for (const d of dialogues)
    for (const line of d.split('\n')) {
      const m = line.match(/^\s*([^:"(\n]{2,40}?)\s*(?:\([^)]*\))?\s*:/)
      if (m && !['Narrator', 'System', 'Off-panel'].includes(m[1])) out.add(m[1])
    }
  return [...out]
}

const clip = (s: string) => (s.length > 70 ? `${s.slice(0, 67)}...` : s)

/** The problem to send back, or null when the batch reads cleanly. `people` = every name that can appear in it. */
export function repetitionProblem(text: string, people: string[]): string | null {
  const sentences = splitSentences(text.trim(), getLanguage(DEFAULT_LANGUAGE)).filter((s) => s.trim())
  const problems: string[] = []

  const label = text.match(/#\d+/)
  if (label) problems.push(`You wrote "${label[0]}". That is a label in the facts, never words to say: describe the person instead.`)

  const names = [...new Set(people.map((p) => p.trim()).filter(Boolean))]
  const seen = mentions(sentences, names)
  const flagged = new Set<number>()
  names.forEach((name, p) => {
    for (let k = 0; k + 1 < sentences.length && !flagged.has(p); k++) {
      // Two sentences in a row that both open on them, the first about no one else: he or she would be clear.
      if (seen[k].subject === p && seen[k].named.size === 1 && !seen[k].otherClause && seen[k + 1].subject === p) {
        flagged.add(p)
        problems.push(`"${forms(name).at(-1)}" is named in two sentences in a row: "${clip(sentences[k])}" / "${clip(sentences[k + 1])}".`)
      }
    }
    for (let k = 0; k + DENSE.window <= sentences.length && !flagged.has(p); k++) {
      const run = seen.slice(k, k + DENSE.window)
      if (run.filter((m) => m.subject === p).length >= DENSE.hits) {
        flagged.add(p)
        problems.push(`"${forms(name).at(-1)}" opens ${DENSE.hits} of ${DENSE.window} sentences in a row, from "${clip(sentences[k])}".`)
      }
    }
  })

  // The same description, word for word, three times within five sentences.
  // An unnamed person opening sentence after sentence by the same role ("The superior mocks… The superior sneers…").
  const shared = (a: Set<string>, b: Set<string>) => [...a].find((w) => b.has(w))
  const roleFlagged = new Set<string>()
  for (let k = 0; k + 1 < sentences.length; k++) {
    const word = shared(seen[k].role, seen[k + 1].role)
    if (word && !roleFlagged.has(word) && seen[k].named.size === 0 && !seen[k].otherClause) {
      roleFlagged.add(word)
      problems.push(`Two sentences in a row open on "the ${word}": "${clip(sentences[k])}" / "${clip(sentences[k + 1])}".`)
    }
  }
  for (let k = 0; k + DENSE.window <= sentences.length; k++) {
    const counts = new Map<string, number>()
    for (const m of seen.slice(k, k + DENSE.window)) for (const w of m.role) counts.set(w, (counts.get(w) ?? 0) + 1)
    for (const [word, n] of counts)
      if (n >= DENSE.hits && !roleFlagged.has(word)) {
        roleFlagged.add(word)
        problems.push(`"the ${word}" opens ${n} of ${DENSE.window} sentences in a row, from "${clip(sentences[k])}".`)
      }
  }

  // A description reused word for word ("the older uniformed superior") is the same irritation as a repeated name.
  // Every "the" + two or three words is a candidate; the longest repeated one is reported.
  const phrases = sentences.map((s) => {
    const words = s.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? []
    const out: string[] = []
    words.forEach((w, k) => {
      if (w !== 'the') return
      for (const n of [2, 3]) {
        const tail = words.slice(k + 1, k + 1 + n)
        if (tail.length === n && !tail.some((t) => FILLER.has(t))) out.push(`the ${tail.join(' ')}`)
      }
    })
    return out
  })
  const reported = new Set<string>()
  for (let k = 0; k + DENSE.window <= sentences.length + 1; k++) {
    const run = phrases.slice(k, k + DENSE.window + 1)
    const counts = new Map<string, number>()
    for (const list of run) for (const ph of list) counts.set(ph, (counts.get(ph) ?? 0) + 1)
    for (const [ph, n] of [...counts].sort((x, y) => y[0].length - x[0].length))
      if (n >= DENSE.hits && !reported.has(ph) && ![...reported].some((r) => r.includes(ph) || ph.includes(r))) {
        reported.add(ph)
        problems.push(`"${ph}" is said ${n} times within a few sentences. Say it once, then a pronoun or a shorter form.`)
      }
  }

  if (problems.length === 0) return null
  return (
    `${problems.join(' ')} Someone only listening tires of hearing the same name or description again; use he, she, they ` +
    'or a short role where it is still clear who is meant, and keep a name wherever the speaker changes to someone a pronoun would not pick out.'
  )
}

/**
 * The listener check on narrate's prose (repeatedNames.ts). The failing cases are chapter 75's real lines.
 *   pnpm check
 */
import assert from 'node:assert/strict'
import { repetitionProblem, speakerNames } from '../../main/features/narration/generation/repeatedNames'

const cast = ['Davina Bonetti', 'Val', 'Nico', 'Emeric', 'Louis Lavigne', 'Lavigne', 'Mr. Angelini', 'Mikey']

// Ch75 as voiced: a description said in three sentences close together.
const superior =
  'The superior keeps shouting over him. The older uniformed superior asks if Emeric knows how many important people that circus upset. ' +
  'Emeric asks whether he is saying it is not their job, and the older uniformed superior answers that the criminals were taking each other hostage. ' +
  'Emeric says the chateau was full of stolen goods, and the older uniformed superior sneers that the Ile de France gets the credit.'
assert.match(repetitionProblem(superior, cast) ?? '', /"the older uniformed superior" is said 3 times/)

// One name back to back with nobody else in the first sentence.
assert.match(
  repetitionProblem('Davina turns sharply. Davina asks if he means it.', cast) ?? '',
  /"Davina" is named in two sentences in a row/,
)

// The same, fixed: a pronoun where it is clear.
assert.equal(repetitionProblem('Davina turns sharply. She asks if he means it.', cast), null)

// A conversation that names each speaker as the turn passes is what keeps it clear by ear: never flagged.
assert.equal(
  repetitionProblem(
    'Val asks what now. Davina says the camera data has been scrambled. Nico tells her to hold off. Davina agrees, and Val shrugs.',
    cast,
  ),
  null,
)

// Back to back is fine when the first sentence also had someone else in it: "she" could mean either.
assert.equal(repetitionProblem('Davina tells Val she was wrong. Davina then leaves.', cast), null)

// Opening three of four sentences on one person is too many, even with others in between.
assert.match(
  repetitionProblem('Davina asks Val for the plate. Davina leans closer. Val shrugs. Davina sighs at the screen.', cast) ?? '',
  /"Davina" opens 3 of 4 sentences/,
)
// A name in object position next to a "he" who is someone else is needed: a pronoun would be ambiguous.
assert.equal(repetitionProblem('He tells Emeric he is a disgrace. Emeric is stunned.', cast), null)
// Same when someone unnamed takes a clause in the first sentence: "he" would now point at either man.
assert.equal(
  repetitionProblem('Emeric asks if it is their job, and the superior answers no. Emeric says the goods were stolen.', cast),
  null,
)
assert.equal(repetitionProblem('Emeric sits while his officer shouts at him. Emeric says he acted on a tip.', cast), null)
// A scene-opening clause before the name still counts as opening on them.
assert.match(repetitionProblem('Meanwhile, out on the road, Nico yawns. Nico complains about the drive.', cast) ?? '', /"Nico"/)

// A longer name claims its span: "Louis Lavigne" is not also a mention of Lavigne, his mother.
assert.equal(repetitionProblem('Lavigne waits by the phone. The alert shows Louis Lavigne, age four.', cast), null)
// A title is not the name: "Mr. Angelini" is said as Angelini.
assert.match(repetitionProblem('Mr. Angelini sighs. Angelini sits down.', cast) ?? '', /"Angelini"/)

// A face-group label leaking into the prose is always a problem.
assert.match(repetitionProblem('Then #3 reads it aloud.', cast) ?? '', /"#3"/)

// Grammar is not a description: "the man who" and the like never count.
assert.equal(repetitionProblem('He sees the man who left. She hears the man who left. They follow the man who left.', cast), null)

// An unnamed person opening sentence after sentence by the same role is the same irritation as a repeated name.
assert.match(repetitionProblem('The superior mocks it. The superior keeps shouting. The superior sneers.', []) ?? '', /"the superior"/)
assert.equal(repetitionProblem('The superior mocks it. He keeps shouting. Emeric waits. The superior sneers.', cast), null)
assert.equal(repetitionProblem('The next morning, Val waits. The next train is late.', cast), null, 'a time is not a role')

// Cast rows as the DB stores them: a nickname in brackets, lowercase as typed.
assert.match(repetitionProblem('Val sighs. Val sits down.', ['Valentine (Val)']) ?? '', /"Val"/)
assert.match(repetitionProblem('Bremerton sighs. Bremerton sits down.', ['bremerton']) ?? '', /"Bremerton"/)
assert.match(repetitionProblem('Mr. Angelini sighs. Angelini sits down.', ['mr. angelini']) ?? '', /"Angelini"/)

// The speakers in a batch's facts, without the labels that are not people.
assert.deepEqual(speakerNames(['Davina: "Got it."\nVal (thinking): Hm.\nNarrator: Later.\nOff-panel: "Boss!"', '#1: "Plant?"']), [
  'Davina',
  'Val',
  '#1',
])

console.log('repeatedNames.check.ts: listener check passed')

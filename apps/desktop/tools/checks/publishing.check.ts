import assert from 'node:assert/strict'
import { FALLBACK_TEMPLATES, fillTemplate, mergeDefaults, parseJson, isVisibility } from '../../main/features/publishing/defaults'
import { youtubeChaptersBlock } from '../../main/features/video/chapterBlock'
import { buildMetadataPrompt } from '../../main/features/publishing/prompts/metadata'

function main() {
  // Template placeholders: missing vars become empty, repeated vars fill everywhere.
  assert.equal(
    fillTemplate('{series}: Chapters {first}–{last}', { series: 'Mafia Nanny', first: '1', last: '10' }),
    'Mafia Nanny: Chapters 1–10',
  )
  assert.equal(fillTemplate('x {unknown} y', {}), 'x  y')

  const kind = {
    titleTemplate: 'Kind title {series}',
    descriptionTemplate: null,
    tags: ['a'],
    categoryId: null,
    visibility: 'unlisted' as const,
    madeForKids: null,
    syntheticContent: true,
    playlistIds: ['p1'],
  }
  const general = {
    titleTemplate: 'General {series}',
    descriptionTemplate: 'General desc',
    tags: ['b', 'c'],
    categoryId: '24',
    visibility: 'private' as const,
    madeForKids: true,
    syntheticContent: null,
    playlistIds: ['p2'],
  }
  const merged = mergeDefaults(kind, general)
  assert.equal(merged.titleTemplate, 'Kind title {series}', 'kind value wins')
  assert.equal(merged.descriptionTemplate, 'General desc', 'missing kind value falls back to series default')
  assert.equal(merged.categoryId, '24')
  assert.deepEqual(merged.tags, ['a'])
  assert.equal(merged.visibility, 'unlisted')
  assert.equal(merged.madeForKids, true)
  assert.equal(merged.syntheticContent, true)
  assert.deepEqual(merged.playlistIds, ['p1'])

  const empty = mergeDefaults(null, null)
  assert.equal(empty.titleTemplate, null)
  assert.equal(mergeDefaults(null, general).titleTemplate, 'General {series}')

  for (const [name, tpl] of Object.entries(FALLBACK_TEMPLATES)) {
    assert.ok(tpl.title.length > 0, `${name} has a default title template`)
  }
  assert.equal(parseJson('{bad json', { safe: true }).safe, true)
  assert.equal(isVisibility('private'), true)
  assert.equal(isVisibility('friends'), false)

  // YouTube chapter block rules: 00:00 first, 3+ entries, each segment >= 10s.
  const markers = [
    { start: 0, title: 'Chapter 1' },
    { start: 100, title: 'Chapter 2' },
    { start: 250, title: 'Chapter 3' },
  ]
  assert.equal(youtubeChaptersBlock(markers, 400), '00:00 Chapter 1\n01:40 Chapter 2\n04:10 Chapter 3')
  assert.match(youtubeChaptersBlock([{ start: 30, title: 'Chapter 1' }, ...markers.slice(1)], 400), /^00:00 Intro/)
  assert.equal(youtubeChaptersBlock(markers.slice(0, 2), 400), '', 'fewer than 3 chapters has no block')
  assert.equal(
    youtubeChaptersBlock([markers[0], { start: 5, title: 'Short' }, markers[2]], 400),
    '',
    'a segment under 10s disqualifies the block',
  )
  assert.equal(youtubeChaptersBlock(markers, 255), '', 'the last chapter must also last 10s')

  // Metadata prompt: series name/title rule, range chapter block verbatim, prior-series references and user message.
  const prompt = buildMetadataPrompt({
    seriesTitle: 'Raising Villains the Right Way',
    seriesFacts: { genre: 'fantasy' },
    sourceKind: 'range',
    sourceLabel: 'Chapters 30–40',
    sourceDetails: 'Range of 11 chapters',
    chapterBlock: '00:00 Chapter 30\n10:00 Chapter 31\n20:00 Chapter 32',
    current: { title: 'Old', description: 'Old desc', tags: ['old'] },
    references: [{ title: 'Earlier video', description: 'Earlier desc', tags: ['tag-a'] }],
    userMessage: 'shorter title',
  })
  assert.match(prompt, /MUST appear naturally inside the title/)
  assert.match(prompt, /00:00 Chapter 30\n10:00 Chapter 31\n20:00 Chapter 32/, 'chapter block is embedded verbatim')
  assert.match(prompt, /Earlier video/)
  assert.match(prompt, /shorter title/)

  console.log('publishing: ok')
}

main()

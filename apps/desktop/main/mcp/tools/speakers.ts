import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import sharp from 'sharp'
import { z } from 'zod'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import { panelCropBuffer } from '~/shared/media/panelImage'
import { assertDev } from '~/features/labelling/dev'
import { checkProposal, panelRefs, toNorm, type PanelRefs, type Ref } from '~/features/labelling/speakers'
import { McpToolError } from '../errors'
import { blocks, defineTool } from '../tool'
import { requireChapter } from './state'

/**
 * Speaker labelling by a harness (docs/plans/desktop/26-agent-speakers.md). The harness sees the panel twice (plain,
 * so tails are not hidden, and marked with numbered boxes) and answers with refs. Proposals go to a JSONL file,
 * never to `speaker_labels`: until `pnpm eval:speaker-agent` shows the harness beats the nearest-face guess, its
 * labels are a measurement, not training data. Dev builds only, like the app's own labelling view.
 */

const SPEAKER_RULES = [
  'Coordinates are 0-1000 of the picture width/height, [x1,y1,x2,y2]; the marked picture has a ruler every 100.',
  'The TAIL decides. Follow each bubble’s tail or pointer to the face it points at. Being nearest is not evidence: use the nearest face only when the bubble has no tail AND only one character could be talking.',
  'A tail that leaves the panel, or a speaker who is not in the panel: "offscreen". A speaker who IS visible but has no F box (head turned, cut off): draw the face as NF1 and assign it.',
  'Thought (inner monologue): cloud or bubbly outline, a trail of small circles instead of a tail, or soft/dashed outline. Set thought: true; it still has an owner (a face or offscreen).',
  'Narration: rectangular caption boxes, narrator text, game/system windows. Speaker "narration", never a thought.',
  'Shouts (jagged outline) are speech of whoever the tail points at. Bubbles joined together share one speaker.',
  'Every B box needs an answer. T boxes are free text (sound effects, lettering): answer one only when it is spoken.',
  'A bubble with no B box: draw it as NB1 (tight around the outline) and answer it. Never redraw a box that exists.',
  'When the evidence is not clear, answer "unsure". A wrong label costs more than an unsure one.',
]

const where = { slug: z.string(), chapterNumber: z.number(), panelIndex: z.number().int().min(0) }

const devOnly = () => assertDev((message) => new McpToolError('NOT_READY', message))

async function loadPanel(slug: string, chapterNumber: number, panelIndex: number) {
  const chapter = requireChapter(slug, chapterNumber)
  const panel = panelsRepo.listPanelsByChapter(chapter.id).find((p) => p.panelIndex === panelIndex)
  if (!panel) throw new McpToolError('NOT_FOUND', `No panel ${panelIndex} in ${slug} #${chapterNumber}`)
  if (panel.bubblesModel === null) throw new McpToolError('NOT_READY', 'This panel has no detection yet: run castId first')
  const png = await panelCropBuffer(panel)
  const meta = png && (await sharp(png).metadata())
  if (!png || !meta?.width || !meta.height) throw new McpToolError('NOT_FOUND', 'The panel image could not be read')
  const detected = panelBubblesRepo.listByPanelIds([panel.id]).get(panel.id) ?? []
  const refs = panelRefs(
    meta.width,
    meta.height,
    panelFacesRepo.listByPanel(panel.id),
    detected.filter((b) => b.kind === 'bubble'),
    detected.filter((b) => b.kind === 'text_free'),
  )
  return { panel, png, refs }
}

const LONG_SIDE = 1600

/** The crop with every box drawn and numbered, plus a 0-1000 ruler on the top and left edges. */
function overlaySvg(refs: PanelRefs, w: number, h: number): string {
  const font = Math.max(14, Math.round(Math.max(w, h) / 70))
  const stroke = Math.max(2, Math.round(font / 7))
  const s = w / refs.width
  const box = ({ ref, box: b }: Ref, colour: string) => {
    const [x, y] = [b.x1 * s, b.y1 * s]
    const tagW = font * (0.62 * ref.length + 0.5)
    return (
      `<rect x="${x}" y="${y}" width="${(b.x2 - b.x1) * s}" height="${(b.y2 - b.y1) * s}" fill="none" stroke="${colour}" stroke-width="${stroke}"/>` +
      `<rect x="${x}" y="${y}" width="${tagW}" height="${font * 1.25}" fill="${colour}"/>` +
      `<text x="${x + font * 0.25}" y="${y + font}" font-size="${font}" font-weight="bold" fill="#fff">${ref}</text>`
    )
  }
  const ticks = [100, 200, 300, 400, 500, 600, 700, 800, 900]
    .map((t) => {
      const [x, y] = [(t / 1000) * w, (t / 1000) * h]
      const small = font * 0.7
      return (
        `<line x1="${x}" y1="0" x2="${x}" y2="${small}" stroke="#e00" stroke-width="2"/>` +
        `<text x="${x + 2}" y="${small * 1.9}" font-size="${small}" fill="#e00">${t}</text>` +
        `<line x1="0" y1="${y}" x2="${small}" y2="${y}" stroke="#e00" stroke-width="2"/>` +
        `<text x="${small + 2}" y="${y + small * 0.35}" font-size="${small}" fill="#e00">${t}</text>`
      )
    })
    .join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" font-family="DejaVu Sans, sans-serif">` +
    refs.faces.map((r) => box(r, '#00a152')).join('') +
    refs.bubbles.map((r) => box(r, '#2962ff')).join('') +
    refs.freeText.map((r) => box(r, '#ff6d00')).join('') +
    ticks +
    '</svg>'
  )
}

async function pictures(png: Buffer, refs: PanelRefs) {
  const scale = Math.min(1, LONG_SIDE / Math.max(refs.width, refs.height))
  const [w, h] = [Math.round(refs.width * scale), Math.round(refs.height * scale)]
  const base = () => sharp(png).resize(w, h)
  const plain = await base().jpeg({ quality: 88 }).toBuffer()
  const marked = await base()
    .composite([{ input: Buffer.from(overlaySvg(refs, w, h)) }])
    .jpeg({ quality: 88 })
    .toBuffer()
  return { plain: plain.toString('base64'), marked: marked.toString('base64') }
}

const proposalFile = () => path.join(app.getPath('userData'), 'speaker-proposals.jsonl')

export const speakerTools = [
  defineTool({
    name: 'get_panel_speakers',
    title: 'Panel for speaker labelling',
    description:
      'One panel for labelling who speaks each bubble: its numbered boxes (F faces, B bubbles, T free text, ' +
      'in 0-1000 coordinates), the labelling rules, then the panel as a plain picture and as a marked one. ' +
      'Answer with propose_speakers. Development builds only.',
    input: z.object(where),
    kind: 'read',
    run: async ({ slug, chapterNumber, panelIndex }) => {
      devOnly()
      const { panel, png, refs } = await loadPanel(slug, chapterNumber, panelIndex)
      const norm = (list: Ref[]) => list.map((r) => ({ ref: r.ref, box: toNorm(r.box, refs.width, refs.height) }))
      const { plain, marked } = await pictures(png, refs)
      const header = {
        panelIndex,
        textOnly: panel.textOnly,
        faces: norm(refs.faces),
        bubbles: norm(refs.bubbles),
        freeText: norm(refs.freeText),
        rules: SPEAKER_RULES,
      }
      return blocks([
        { type: 'text', text: JSON.stringify(header) },
        { type: 'text', text: 'Plain picture (read the tails here):' },
        { type: 'image', mimeType: 'image/jpeg', data: plain },
        { type: 'text', text: 'Marked picture (boxes and ruler):' },
        { type: 'image', mimeType: 'image/jpeg', data: marked },
      ])
    },
  }),

  defineTool({
    name: 'propose_speakers',
    title: 'Propose speaker labels',
    description:
      'Your labels for one panel from get_panel_speakers: for every B box, who speaks it (a face ref F#/NF#, ' +
      '"offscreen", "narration" or "unsure") and whether it is a thought. Boxes you draw go in `drawn`. Checked ' +
      'strictly; on BAD_INPUT fix every listed error and send the whole panel again. Saved as a proposal for ' +
      'measuring, never as training data. Development builds only.',
    input: z.object({
      ...where,
      drawn: z
        .array(
          z.object({
            ref: z.string().describe('NB1, NB2… for a bubble, NF1, NF2… for a face'),
            kind: z.enum(['bubble', 'face']),
            box: z.tuple([z.number(), z.number(), z.number(), z.number()]).describe('[x1,y1,x2,y2] in 0-1000'),
          }),
        )
        .optional(),
      bubbles: z.array(
        z.object({
          bubble: z.string().describe('B#, T# or NB#'),
          speaker: z.string().describe('F#, NF#, "offscreen", "narration" or "unsure"'),
          thought: z.boolean().optional(),
        }),
      ),
      model: z.string().max(80).optional().describe('The model that wrote the labels'),
    }),
    kind: 'write',
    run: async ({ slug, chapterNumber, panelIndex, drawn, bubbles, model }, ctx) => {
      devOnly()
      const { panel, refs } = await loadPanel(slug, chapterNumber, panelIndex)
      const { errors, labels, unsure } = checkProposal({ drawn, bubbles }, refs)
      if (errors.length) throw new McpToolError('BAD_INPUT', 'The labels broke the rules', { errors })
      const row = {
        at: new Date().toISOString(),
        harness: ctx.harness,
        model,
        panelId: panel.id,
        slug,
        chapterNumber,
        panelIndex,
        labels,
        unsure,
      }
      await fs.promises.appendFile(proposalFile(), JSON.stringify(row) + '\n')
      return { saved: labels.length, unsure: unsure.length }
    },
  }),
]

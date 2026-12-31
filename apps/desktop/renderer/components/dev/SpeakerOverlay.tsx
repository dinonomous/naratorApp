import { cn } from '@/lib/utils'
import type { Box, Speaker } from '~/features/labelling/speakers'
import type { VisionLineSuggestion } from '~/features/labelling/visionSuggestions'

type Bubble = Box & { id: number }
type FaceBox = Box & { id: number }

/**
 * The speaker editor's drawing: every bubble outlined, and a line from each bubble to the face that speaks it.
 * A dashed line is a guess nobody has confirmed; a solid one is a saved label. Click a bubble to make it the one
 * being edited; the card then routes the next face click to it (see SpeakerEditor).
 *
 * One SVG in the panel crop's own pixel space, stretched over the image, so the boxes need no measuring. Strokes are
 * `non-scaling-stroke`: the panel is drawn anywhere from 14rem to 30rem wide and a scaled 2px line would vanish.
 */
export function SpeakerOverlay({
  bubbles,
  faces,
  drawnFaces,
  answers,
  confirmed,
  activeBubbleId,
  panelWidth,
  panelHeight,
  onPickBubble,
  onPickFace,
  visionLines,
}: {
  bubbles: Bubble[]
  /** Every face a bubble may link to: detected ones and drawn ones. */
  faces: FaceBox[]
  /** Faces a person drew (a head turned away, a face the detector missed). Drawn here, since they have no `panel_faces` row for FaceBoxOverlay to show. */
  drawnFaces: FaceBox[]
  /** What each bubble currently says, by bubble id. */
  answers: Map<number, Speaker>
  /** Bubble ids whose answer is exactly what is saved. */
  confirmed: Set<number>
  activeBubbleId: number | null
  panelWidth: number
  panelHeight: number
  onPickBubble: (id: number) => void
  onPickFace: (id: number, point: { x: number; y: number }) => void
  /** Vision check only: stored Vision suggestion per bubble (unmapped/misaligned panels omit it). */
  visionLines?: Map<number, VisionLineSuggestion>
}) {
  if ((bubbles.length === 0 && drawnFaces.length === 0) || panelWidth <= 0 || panelHeight <= 0) return null
  const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 })
  const faceById = new Map(faces.map((f) => [f.id, f]))

  return (
    <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${panelWidth} ${panelHeight}`} preserveAspectRatio="none">
      {drawnFaces.map((f) => (
        <rect
          key={f.id}
          x={f.x1}
          y={f.y1}
          width={f.x2 - f.x1}
          height={f.y2 - f.y1}
          rx={4}
          vectorEffect="non-scaling-stroke"
          className="pointer-events-auto cursor-pointer fill-transparent stroke-[#3fbf7f] stroke-2 hover:fill-[#3fbf7f]/15"
          onClick={(e) => {
            e.stopPropagation()
            onPickFace(f.id, { x: e.clientX, y: e.clientY })
          }}
        >
          <title>A face you drew · pick a bubble, then click here · or click with no bubble picked to tag this face</title>
        </rect>
      ))}
      {bubbles.map((b) => {
        const answer = answers.get(b.id)
        const face = answer?.kind === 'face' && answer.faceId !== null ? faceById.get(answer.faceId) : undefined
        const active = b.id === activeBubbleId
        const saved = confirmed.has(b.id)
        const from = centre(b)
        const to = face && centre(face)
        const vision = visionLines?.get(b.id)
        return (
          <g key={b.id}>
            {to && (
              <line
                x1={from.x}
                y1={from.y}
                x2={to.x}
                y2={to.y}
                vectorEffect="non-scaling-stroke"
                className={cn('stroke-brand', active ? 'stroke-[4px]' : 'stroke-[3px]')}
                strokeDasharray={saved ? undefined : '6 5'}
                strokeLinecap="round"
              />
            )}
            <rect
              x={b.x1}
              y={b.y1}
              width={b.x2 - b.x1}
              height={b.y2 - b.y1}
              vectorEffect="non-scaling-stroke"
              strokeDasharray={saved ? undefined : '6 5'}
              className={cn(
                'pointer-events-auto cursor-pointer stroke-brand stroke-2 hover:fill-brand/15',
                active ? 'fill-brand/20' : 'fill-transparent',
              )}
              onClick={(e) => {
                e.stopPropagation()
                onPickBubble(b.id)
              }}
            >
              <title>
                {describe(answer)}
                {vision ? ` · Vision: ${describeVisionLine(vision)}` : ''} · click, then click the speaker&apos;s face
              </title>
            </rect>
          </g>
        )
      })}
    </svg>
  )
}

/** One bubble's answer in words: the tooltip here, the footer in SpeakerEditor. */
export function describe(answer: Speaker | undefined): string {
  if (!answer) return 'No speaker yet'
  if (answer.kind === 'narration') return 'Narration (nobody speaks it)'
  const how = answer.thought ? 'Thought' : 'Spoken'
  return answer.kind === 'offscreen' ? `${how} by someone off-panel` : `${how} by the linked face`
}

/** A stored Vision line in words, including where a borrowed character was seen in the chapter. */
export function describeVisionLine(line: VisionLineSuggestion): string {
  const name = line.borrowed
    ? `${line.borrowed.name} · panel ${line.borrowed.panelIndex} (no face box here)`
    : (line.speakerName ?? 'unparsed speaker')
  const how = line.thought ? ' (thinking)' : ''
  return `${name}${how}: "${line.text}"`
}

import { Tag } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { resolveLabels, type Box } from '~/features/labelling/speakers'
import { suggestedAnswer } from '~/features/labelling/visionSuggestions'
import { useLabelling } from './LabellingContext'

type Tagged = Box & { id: number }
type ListPanel = { id: number; bubbles: Tagged[]; faces: Tagged[] }

/**
 * The All-panels tab as one labelling pass: every panel, large, so a panel's speakers, Vision check, free text and
 * rotation are all confirmed together in one pass.
 */
export function useLabelledPanels<P extends ListPanel>(panels: P[]): { list: P[]; large: boolean } {
  const lab = useLabelling()
  if (!lab || lab.mode === 'off') return { list: panels, large: false }
  return { list: panels, large: true }
}

/** The Cast ID view's switch for the labelling pass, with this chapter's progress. Null outside a LabellingProvider. */
export function LabellingToolbar({ panels }: { panels: ListPanel[] }) {
  const lab = useLabelling()
  if (!lab) return null

  const done = panels.filter((p) => {
    const labels = lab.byPanel.get(p.id)
    if (labels?.textReview == null || labels.rotation == null) return false
    if (p.bubbles.length === 0) return true
    const { saved } = resolveLabels(labels.speakerLabels, p.bubbles, p.faces)
    if (!(saved.size > 0 && p.bubbles.every((b) => saved.has(b.id)))) return false
    const vision = labels.vision
    if (!vision?.aligned) return true
    const lines = new Map(vision.lines.filter((l) => l.bubbleId !== undefined).map((l) => [l.bubbleId!, l]))
    return p.bubbles.every((b) => {
      const save = saved.get(b.id)
      if (!save) return false
      const line = lines.get(b.id)
      if (!line) return true
      const visionAnswer = suggestedAnswer(line)
      return save.kind === visionAnswer.kind && save.faceId === visionAnswer.faceId && save.thought === visionAnswer.thought
    })
  }).length

  return (
    <Button
      size="sm"
      variant={lab.mode === 'label' ? 'secondary' : 'ghost'}
      onClick={() => lab.setMode(lab.mode === 'label' ? 'off' : 'label')}
      title="Label every panel in one pass: speakers, Vision check, free text and rotation. Saved as training data for the next models"
    >
      <Tag />
      {lab.mode === 'label' ? `Labelling · ${done}/${panels.length} panels` : 'Label panels'}
    </Button>
  )
}

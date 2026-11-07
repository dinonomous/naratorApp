import { MessageCircle, Type } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { resolveLabels, type Box } from '~/features/labelling/speakers'
import { useLabelling } from './LabellingContext'

type Tagged = Box & { id: number }
type ListPanel = { id: number; bubbles: Tagged[]; faces: Tagged[] }

/**
 * The All-panels tab as a labelling pass: which cards it shows and how big. Speakers: only panels with a bubble
 * (a panel whose only bubble was missed has none until one is drawn, so labelled ones count too), large, since the
 * bubble has to be READ to say who speaks it. Text: every panel, since any of them can hold text the model missed.
 */
export function useLabelledPanels<P extends ListPanel>(panels: P[]): { list: P[]; large: boolean } {
  const lab = useLabelling()
  if (!lab || lab.mode === 'off') return { list: panels, large: false }
  if (lab.mode === 'text') return { list: panels, large: true }
  return { list: panels.filter((p) => p.bubbles.length > 0 || (lab.byPanel.get(p.id)?.speakerLabels.length ?? 0) > 0), large: true }
}

/** The Cast ID view's switches for the two passes, with this chapter's progress. Null outside a LabellingProvider. */
export function LabellingToolbar({ panels }: { panels: ListPanel[] }) {
  const lab = useLabelling()
  if (!lab) return null
  const withBubbles = panels.filter((p) => p.bubbles.length > 0 || (lab.byPanel.get(p.id)?.speakerLabels.length ?? 0) > 0)
  const labelled = withBubbles.filter((p) => {
    const { saved } = resolveLabels(lab.byPanel.get(p.id)?.speakerLabels ?? [], p.bubbles, p.faces)
    return saved.size > 0 && p.bubbles.every((b) => saved.has(b.id))
  }).length
  const checked = panels.filter((p) => lab.byPanel.get(p.id)?.textReview).length
  const toggle = (to: 'speakers' | 'text') => lab.setMode(lab.mode === to ? 'off' : to)

  return (
    <>
      {withBubbles.length > 0 && (
        <Button
          size="sm"
          variant={lab.mode === 'speakers' ? 'secondary' : 'ghost'}
          onClick={() => toggle('speakers')}
          title="Say who speaks each bubble: click a bubble, then the face. Saved as training data for the speaker model"
        >
          <MessageCircle />
          {lab.mode === 'speakers' ? `Speakers · ${labelled}/${withBubbles.length} panels` : 'Label speakers'}
        </Button>
      )}
      <Button
        size="sm"
        variant={lab.mode === 'text' ? 'secondary' : 'ghost'}
        onClick={() => toggle('text')}
        title="Check every panel's free text: drop wrong boxes, draw missed ones, mark text-only panels. Training data for the facebubble model"
      >
        <Type />
        {lab.mode === 'text' ? `Text · ${checked}/${panels.length} panels` : 'Check text'}
      </Button>
    </>
  )
}

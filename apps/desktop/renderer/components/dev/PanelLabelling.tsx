import { Check, MessageCircle, Type } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useLabelling } from './LabellingContext'
import { useSpeakerEditor, type LabelPanel } from './SpeakerEditor'
import { useTextEditor } from './TextEditor'
import type { LabelMode } from './devTools'

const NONE: never[] = []

/**
 * A panel card's label editors, as three pieces the card places: `overlay` inside the picture wrapper, `buttons` in
 * its bottom bar, `footer` under the picture. Everything is null outside a LabellingProvider (and so in a packaged
 * build); `takeFaceClick` then always declines and the card's face boxes open the name menu as usual.
 */
export function usePanelLabelling(
  panel: LabelPanel & { panelIndex: number; textOnly: boolean },
  onAppChanged?: () => void | Promise<void>,
) {
  const lab = useLabelling()
  const labels = lab?.byPanel.get(panel.id)
  const mode: LabelMode = lab?.mode ?? 'off'
  const saved = async () => {
    await lab?.refetch()
    await onAppChanged?.()
  }

  const speakers = useSpeakerEditor(panel, labels?.speakerLabels ?? NONE, mode === 'speakers', saved)
  const text = useTextEditor(
    {
      seriesSlug: lab?.seriesSlug ?? '',
      chapterNumber: lab?.chapterNumber ?? 0,
      panelIndex: panel.panelIndex,
      panelId: panel.id,
      panelWidth: panel.panelWidth,
      panelHeight: panel.panelHeight,
    },
    labels,
    panel.textOnly,
    mode === 'text',
    saved,
  )

  if (!lab) return { overlay: null, footer: null, buttons: null, takeFaceClick: speakers.takeFaceClick }

  const toggle = (to: LabelMode) => lab.setMode(mode === to ? 'off' : to)
  const iconButton = 'size-6 text-white hover:bg-white/20 hover:text-white'
  const buttons = (
    <>
      <Button
        size="icon"
        variant="ghost"
        className={cn(iconButton, mode === 'speakers' && 'bg-white/20')}
        title={`${speakers.confirmedCount}/${speakers.bubbleCount} bubbles have a confirmed speaker — click to ${mode === 'speakers' ? 'hide' : 'edit'} speakers`}
        onClick={() => toggle('speakers')}
      >
        {speakers.allConfirmed ? <Check className="size-3.5" /> : <MessageCircle className="size-3.5" />}
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className={cn(iconButton, mode === 'text' && 'bg-white/20')}
        title={`${text.checked ? 'Text checked' : 'Text not checked yet'} — click to ${mode === 'text' ? 'hide' : 'check'} free text`}
        onClick={() => toggle('text')}
      >
        {text.checked ? <Check className="size-3.5" /> : <Type className="size-3.5" />}
      </Button>
    </>
  )

  return {
    overlay: speakers.overlay ?? text.overlay,
    footer: speakers.footer ?? text.footer,
    buttons,
    takeFaceClick: speakers.takeFaceClick,
  }
}

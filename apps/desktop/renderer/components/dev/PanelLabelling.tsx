import { useState } from 'react'
import { Check, Tag } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useLabelling } from './LabellingContext'
import { useRotationEditor } from './RotationEditor'
import { useSpeakerEditor, type LabelPanel } from './SpeakerEditor'
import { useTextEditor } from './TextEditor'
import type { LabelMode } from './devTools'

const NONE: never[] = []

/**
 * A panel card's label editors, as three pieces the card places: `overlay` inside the picture wrapper, `buttons` in
 * its bottom bar, `footer` under the picture. One pass combines speakers, Vision check, free text and rotation; one
 * Confirm saves only the parts that still need it. Everything is null outside a LabellingProvider (and so in a
 * packaged build); `takeFaceClick` then always declines and the card's face boxes open the name menu as usual.
 */
export function usePanelLabelling(
  panel: LabelPanel & { panelIndex: number; textOnly: boolean },
  onAppChanged?: () => void | Promise<void>,
  onPickDrawnFace?: (
    face: { id: number; box: { x1: number; y1: number; x2: number; y2: number } },
    point: { x: number; y: number },
  ) => void,
) {
  const [saving, setSaving] = useState(false)
  const lab = useLabelling()
  const labels = lab?.byPanel.get(panel.id)
  const vision = labels?.vision ?? null
  const mode: LabelMode = lab?.mode ?? 'off'
  const open = mode === 'label'
  const saved = async () => {
    await lab?.refetch()
    await onAppChanged?.()
  }

  const rotation = useRotationEditor(panel.id, labels, open)
  const speakers = useSpeakerEditor(panel, labels?.speakerLabels ?? NONE, open, {
    vision,
    visionCheck: open,
    characters: lab?.characters ?? [],
    onPickDrawnFace,
    rotationTurns: rotation.previewTurns,
  })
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
    open,
    rotation.previewTurns,
  )

  if (!lab) return { overlay: null, footer: null, buttons: null, takeFaceClick: speakers.takeFaceClick, previewTurns: 0 }

  const allChecked = !speakers.needsSave && text.checked && rotation.checked
  const confirmAll = async () => {
    setSaving(true)
    try {
      let ok = true
      let visionUpdated = false
      let savedAny = false
      if (speakers.needsSave) {
        const r = await speakers.confirm()
        if (!r.ok) ok = false
        visionUpdated = visionUpdated || r.visionUpdated
        savedAny = savedAny || r.ok
      }
      if (text.needsSave) {
        const r = await text.confirm()
        if (!r) ok = false
        savedAny = savedAny || r
      }
      if (rotation.needsSave) {
        const r = await rotation.confirm()
        if (!r) ok = false
        savedAny = savedAny || r
      }
      if (savedAny) await saved()
      if (ok)
        toast.success(
          `Panel ${panel.panelIndex} labels confirmed`,
          visionUpdated ? { description: 'Vision dialogue speaker names updated' } : undefined,
        )
    } finally {
      setSaving(false)
    }
  }

  const iconButton = 'size-6 text-white hover:bg-white/20 hover:text-white'
  const buttons = (
    <Button
      size="icon"
      variant="ghost"
      className={cn(iconButton, open && 'bg-white/20')}
      title={
        allChecked
          ? 'Panel labels checked (speakers, Vision check, text, rotation) — click to hide'
          : 'Label this panel: speakers, Vision check, free text and rotation'
      }
      onClick={() => lab.setMode(open ? 'off' : 'label')}
    >
      {allChecked ? <Check className="size-3.5" /> : <Tag className="size-3.5" />}
    </Button>
  )

  const overlay = open ? (
    <>
      {speakers.overlay}
      {text.overlay}
    </>
  ) : null

  const footer = open ? (
    <div className="space-y-2 border-t p-2">
      <div className="flex flex-wrap items-center gap-1.5">{speakers.controls}</div>
      <div className="flex flex-wrap items-center gap-1.5">{text.controls}</div>
      <div className="flex flex-wrap items-center gap-1.5">{rotation.controls}</div>
      {!allChecked && (
        <div className="flex justify-end">
          <Button size="sm" disabled={saving} onClick={confirmAll}>
            <Check /> Confirm panel
          </Button>
        </div>
      )}
    </div>
  ) : null

  return {
    overlay,
    footer,
    buttons,
    takeFaceClick: speakers.takeFaceClick,
    previewTurns: rotation.previewTurns,
  }
}

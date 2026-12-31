import { useState } from 'react'
import { RotateCcw, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import type { PanelLabels } from './LabellingContext'

const describe = (turns: number) => (turns === 0 ? 'upright' : `${turns * 90}° clockwise`)

/**
 * Panel orientation training data (dev builds only): which panels are sideways and how many clockwise quarter turns
 * make them upright. The card previews the selected turn; nothing is saved until the panel's Confirm button. A
 * checked upright panel still writes a row (0), so "checked, no rotation" and "nobody looked" stay different. The
 * product never reads it.
 */
export function useRotationEditor(panelId: number, labels: PanelLabels | undefined, open: boolean) {
  const saved = labels?.rotation ?? null
  const [edited, setEdited] = useState<number | null>(null)

  const turns = edited ?? saved ?? 0
  const checked = saved !== null && saved === turns
  const needsSave = !checked
  const turn = (delta: number) => setEdited((((turns + delta) % 4) + 4) % 4)

  const confirm = async (): Promise<boolean> => {
    try {
      await getTrpc().labelling.saveRotation.mutate({ panelId, quarterTurns: turns })
      setEdited(null)
      return true
    } catch (err) {
      reportError('Saving panel rotation', err)
      return false
    }
  }

  if (!open) return { controls: null, confirm, checked, needsSave, previewTurns: 0 }

  const controls = (
    <>
      <span className="text-[12px] text-muted-foreground">
        {checked ? `Rotation checked · ${describe(saved ?? 0)}.` : `Rotation preview · ${describe(turns)}.`}
      </span>
      <Button size="sm" variant="secondary" onClick={() => turn(-1)} title="Rotate 90° counterclockwise">
        <RotateCcw />
      </Button>
      <Button size="sm" variant="secondary" onClick={() => turn(1)} title="Rotate 90° clockwise">
        <RotateCw />
      </Button>
      <Button size="sm" variant="secondary" onClick={() => setEdited(0)} title="The panel is already upright">
        Upright
      </Button>
    </>
  )

  return { controls, confirm, checked, needsSave, previewTurns: turns }
}

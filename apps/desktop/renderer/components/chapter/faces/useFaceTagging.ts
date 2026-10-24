import { useState } from 'react'
import { toast } from 'sonner'
import { reportError } from '@/lib/report'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import type { Face } from './FaceBoxOverlay'

type CastMember = RouterOutputs['characters']['list'][number]

/**
 * The FaceTagMenu's state and actions: which detected face it is open for, where it is
 * anchored (both set from the box's click, cleared together), and the name/unname calls.
 * Shared by the panel card and the raw-image canvas, which differ only in what they draw.
 */
export function useFaceTagging<F extends Face>(onFaceAssigned?: () => void | Promise<void>) {
  const [activeFace, setActiveFace] = useState<F | null>(null)
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null)
  const [assigning, setAssigning] = useState(false)

  const open = (face: F, point: { x: number; y: number }) => {
    setActiveFace(face)
    setMenuAnchor(point)
  }

  const close = () => {
    setActiveFace(null)
    setMenuAnchor(null)
  }

  const run = async (work: (faceId: number) => Promise<unknown>, success: string, failure: string) => {
    if (!activeFace) return
    setAssigning(true)
    try {
      await work(activeFace.id)
      toast.success(success)
      close()
      await onFaceAssigned?.()
    } catch (err) {
      reportError(failure, err)
    } finally {
      setAssigning(false)
    }
  }

  const assign = (name: string, description: string | undefined, mode: 'replace' | 'add', success: string) =>
    run(
      (faceId) => getTrpc().characters.assignDetectedFace.mutate({ faceId, name, description, mode }),
      success,
      'Failed to assign character',
    )

  return {
    activeFace,
    menuAnchor,
    assigning,
    open,
    close,
    pickExisting: (character: CastMember) => assign(character.name, undefined, 'add', `Added a reference to “${character.name}”`),
    createNew: (name: string, description: string) => assign(name, description || undefined, 'replace', `Saved character “${name}”`),
    unassign: () => run((faceId) => getTrpc().characters.unassignDetectedFace.mutate(faceId), 'Unassigned', 'Failed to unassign'),
  }
}

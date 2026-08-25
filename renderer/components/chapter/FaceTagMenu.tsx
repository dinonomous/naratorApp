import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Search, UserRoundPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { CropPreview } from './RawImageBboxCanvas'
import type { Box, NatSize } from './bboxGeometry'
import type { RouterOutputs } from '@/lib/trpcTypes'

type CastMember = RouterOutputs['characters']['list'][number]

const MENU_W = 288 // px — must match the w-72 below; used for viewport clamping.
const MENU_MAX_H = 420

/**
 * Floating picker shown at the pointer when a face box is drawn: "who is
 * this" as a left-click popup rather than a form. It is a context menu in
 * spirit (dismisses on outside-click/Escape, portaled above everything,
 * pinned to the click point) but triggered by finishing a drag, not a
 * right-click, and its options are character cards, not a text list — an
 * existing character is exactly this face, one click; a new one is a second
 * step, not the default.
 *
 * The one thing it deliberately does NOT own is Escape — the parent canvas's
 * existing global keydown handler already discards `pendingChar` on Escape,
 * and duplicating that listener here just risks two competing state updates
 * for one keystroke. Outside-click, which the parent has no DOM access to
 * (this is portaled to `document.body`, outside the canvas subtree), is the
 * one dismissal path only this component can implement.
 */
export function FaceTagMenu({
  anchor,
  imageUrl,
  box,
  natSize,
  characters,
  busy,
  onPickExisting,
  onCreateNew,
  onClose,
}: {
  /** Viewport coordinates (clientX/clientY) of the pointer-up that finished the box. */
  anchor: { x: number; y: number }
  imageUrl: string
  box: Box
  natSize: NatSize
  characters: CastMember[]
  busy: boolean
  onPickExisting: (character: CastMember) => void
  onCreateNew: (name: string, description: string) => void
  onClose: () => void
}) {
  const [view, setView] = useState<'pick' | 'create'>('pick')
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (view === 'pick') searchRef.current?.focus()
    else nameRef.current?.focus()
  }, [view])

  const filtered = characters.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()))

  // Clamp so the menu never renders partly off-screen — the click can land
  // anywhere, including the image's own right/bottom edge.
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const left = Math.min(Math.max(8, anchor.x + 12), vw - MENU_W - 8)
  const top = Math.min(Math.max(8, anchor.y + 12), vh - MENU_MAX_H - 8)

  return createPortal(
    <>
      {/* Full-screen transparent overlay: the only reliable way to catch an
          "outside" click on a portaled, arbitrarily-positioned menu. */}
      <div className="fixed inset-0 z-40" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose() }} />
      <div
        className="fixed z-50 flex w-72 flex-col overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg"
        style={{ left, top, maxHeight: MENU_MAX_H }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b bg-muted/30 p-2.5">
          <CropPreview imageUrl={imageUrl} box={box} natSize={natSize} size={40} />
          <div className="min-w-0">
            <p className="text-xs font-medium leading-tight">
              {view === 'pick' ? 'Tag this face' : 'New character'}
            </p>
            <p className="truncate text-[11px] leading-tight text-muted-foreground">
              {view === 'pick' ? 'Pick who this is, or add someone new' : 'Named from this crop'}
            </p>
          </div>
        </div>

        {view === 'pick' ? (
          <>
            <div className="border-b p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && filtered.length === 1) onPickExisting(filtered[0])
                  }}
                  placeholder={`Search ${characters.length} character${characters.length === 1 ? '' : 's'}…`}
                  className="h-8 pl-7 text-xs"
                />
              </div>
            </div>

            <div className="custom-scrollbar flex-1 space-y-1 overflow-y-auto p-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setView('create')}
                className="flex w-full items-center gap-2.5 rounded-md border border-dashed p-2 text-left transition-colors hover:border-primary/50 hover:bg-primary/5 disabled:pointer-events-none disabled:opacity-50"
              >
                <div className="flex size-9 shrink-0 items-center justify-center rounded-full border border-dashed text-muted-foreground">
                  <UserRoundPlus className="size-4" />
                </div>
                <span className="text-xs font-medium">New character…</span>
              </button>

              {filtered.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onPickExisting(c)}
                  className="flex w-full items-center gap-2.5 rounded-md border p-2 text-left transition-colors hover:border-primary/50 hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                >
                  {c.referenceUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={c.referenceUrl} alt={c.name} className="size-9 shrink-0 rounded-full object-cover" />
                  ) : (
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                      {c.name.charAt(0).toUpperCase()}
                    </div>
                  )}
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">{c.name}</span>
                </button>
              ))}

              {characters.length > 0 && filtered.length === 0 && (
                <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                  No character named “{query}”
                </p>
              )}
            </div>
          </>
        ) : (
          <div className="space-y-2 p-2.5">
            <div className="space-y-1">
              <Label htmlFor="facetag-name" className="text-xs">
                Name
              </Label>
              <Input
                id="facetag-name"
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    if (name.trim()) onCreateNew(name.trim(), description.trim())
                  }
                }}
                placeholder="Major Kang"
                className="h-8 text-xs"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="facetag-desc" className="text-xs">
                Description <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Textarea
                id="facetag-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short visual description"
                rows={2}
                className="resize-none text-xs"
              />
            </div>
            <div className="flex gap-2 pt-0.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 flex-1 text-xs"
                disabled={busy}
                onClick={() => (characters.length > 0 ? setView('pick') : onClose())}
              >
                Back
              </Button>
              <Button
                size="sm"
                className={cn('h-7 flex-1 text-xs')}
                disabled={busy || !name.trim()}
                onClick={() => onCreateNew(name.trim(), description.trim())}
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </>,
    document.body,
  )
}

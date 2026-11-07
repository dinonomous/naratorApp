import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Search, UserRoundPlus, UserRoundX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useQuery } from '@/hooks/useQuery'
import { getTrpc } from '@/lib/trpc'
import { cn } from '@/lib/utils'
import { CropPreview } from './CropPreview'
import type { Box, NatSize } from '../canvas/bboxGeometry'
import type { RouterOutputs } from '@/lib/trpcTypes'

type CastMember = RouterOutputs['characters']['list'][number]

const MENU_W = 288 // px — must match the w-72 below; used for viewport clamping.
const MENU_MAX_H = 420
/** How many of the ranked characters sit under "Best matches" before everyone else. */
const BEST = 5

/**
 * Floating picker shown at the pointer when a face box is clicked: "who is
 * this" as a left-click popup rather than a form. It is a context menu in
 * spirit (dismisses on outside-click/Escape, portaled above everything,
 * pinned to the click point) but triggered by a left click, not a
 * right-click, and its options are character cards, not a text list — an
 * existing character is exactly this face, one click; a new one is a second
 * step, not the default.
 *
 * Owns both of its own dismissal paths (Escape and outside-click) rather than
 * leaning on a parent's global keydown handler — it used to rely on one
 * (RawImageBboxCanvas's), and when the character-tagging entry point moved to
 * the panel gallery (PanelCard, which has no such listener) that assumption
 * silently broke Escape. A portaled popup shouldn't depend on what a
 * particular caller happens to wire up elsewhere in the tree.
 */
export function FaceTagMenu({
  anchor,
  imageUrl,
  regionImageUrl,
  regionImageError = false,
  onRetryRegion,
  box,
  natSize,
  characters,
  busy,
  onPickExisting,
  onCreateNew,
  onUnassign,
  onClose,
  subtitle = 'Pick who this is, or add someone new',
  highlightName = null,
  named = false,
  rankFaceIds,
}: {
  /** Viewport coordinates (clientX/clientY) of the pointer-up that finished the box. */
  anchor: { x: number; y: number }
  imageUrl?: string
  regionImageUrl?: string | null
  regionImageError?: boolean
  onRetryRegion?: () => void
  box: Box
  natSize: NatSize
  characters: CastMember[]
  busy: boolean
  onPickExisting: (character: CastMember) => void
  onCreateNew: (name: string, description: string) => void
  /** Clears the name off this face. Only reachable when it has one. */
  onUnassign: () => void
  onClose: () => void
  /** Overrides the header's second line — e.g. what the model already guessed. */
  subtitle?: string
  /**
   * Rings the matching character card, so re-opening a face the model already
   * has an opinion on shows which card that opinion maps to, before the user
   * touches anything.
   */
  highlightName?: string | null
  /** Whether the face carries a name — there is nothing to unassign otherwise. */
  named?: boolean
  /**
   * The detected faces this menu names (one face, or a whole group). When given, the list is ordered best match
   * first (characters.rankForFaces); a box the user just drew has no vector, so it keeps the plain order.
   */
  rankFaceIds?: number[]
}) {
  const [view, setView] = useState<'pick' | 'create'>('pick')
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [regionFailed, setRegionFailed] = useState(false)
  const [regionAttempt, setRegionAttempt] = useState(0)
  useEffect(() => {
    setRegionFailed(false)
    setRegionAttempt(0)
  }, [regionImageUrl])
  const searchRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (view === 'pick') searchRef.current?.focus()
    else nameRef.current?.focus()
  }, [view])

  // Escape always cancels, including while typing in the search/name field —
  // it's the one shortcut that means "never mind" rather than "do a thing",
  // so unlike every other keyboard shortcut in this app it isn't suppressed
  // by focus being in a text input.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const ranking = useQuery<number[]>(
    rankFaceIds?.length ? () => getTrpc().characters.rankForFaces.query({ faceIds: rankFaceIds }) : null,
    [rankFaceIds?.join(',')],
    [],
  )
  // Held back until the ranking lands (a local query, milliseconds) so the cards never jump under the pointer.
  const rankingPending = Boolean(rankFaceIds?.length) && ranking.loading
  const order = new Map(ranking.data.map((id, i) => [id, i]))
  // The model's own pick leads, so the card the subtitle names is the first one; then the ranking; then the rest
  // in their usual order.
  const position = (c: CastMember, i: number) => (c.name === highlightName ? -1 : (order.get(c.id) ?? order.size + i))
  const sorted = characters
    .map((c, i) => ({ c, at: position(c, i) }))
    .sort((a, b) => a.at - b.at)
    .map(({ c }) => c)
  const filtered = sorted.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()))
  const sectioned = order.size > 0 && !query.trim() && filtered.length > BEST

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
      <div
        className="fixed inset-0 z-40"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault()
          onClose()
        }}
      />
      <div
        className="fixed z-50 flex w-72 flex-col overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg"
        style={{ left, top, maxHeight: MENU_MAX_H }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b bg-muted/30 p-2.5">
          {regionImageError ? (
            <button
              type="button"
              aria-label="Retry face preview"
              className="size-10 shrink-0 rounded-md border text-[10px]"
              onClick={onRetryRegion}
            >
              Retry
            </button>
          ) : regionImageUrl !== undefined ? (
            regionImageUrl ? (
              regionFailed ? (
                <button
                  type="button"
                  aria-label="Retry face preview"
                  className="size-10 shrink-0 rounded-md border text-[10px]"
                  onClick={() => {
                    setRegionFailed(false)
                    setRegionAttempt((value) => value + 1)
                  }}
                >
                  Retry
                </button>
              ) : (
                <img
                  src={`${regionImageUrl}&retry=${regionAttempt}`}
                  alt="Detected face preview"
                  className="size-10 shrink-0 rounded-md border object-contain"
                  onError={() => setRegionFailed(true)}
                />
              )
            ) : (
              <div className="flex size-10 shrink-0 items-center justify-center rounded-md border" aria-label="Loading face preview">
                <Loader2 className="size-4 animate-spin" />
              </div>
            )
          ) : imageUrl ? (
            <CropPreview imageUrl={imageUrl} box={box} natSize={natSize} size={40} />
          ) : null}
          <div className="min-w-0">
            <p className="text-xs font-medium leading-tight">{view === 'pick' ? 'Tag this face' : 'New character'}</p>
            <p className="truncate text-[11px] leading-tight text-muted-foreground">
              {view === 'pick' ? subtitle : 'Named from this crop'}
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

              {rankingPending && <LoadingState shape="rows" count={4} />}
              {!rankingPending &&
                filtered.map((c, i) => [
                  sectioned && (i === 0 || i === BEST) && (
                    <p key={`section-${i}`} className="px-1 pb-0.5 pt-1.5 text-[11px] font-medium text-muted-foreground">
                      {i === 0 ? 'Best matches' : 'Everyone else'}
                    </p>
                  ),
                  <button
                    key={c.id}
                    type="button"
                    disabled={busy}
                    onClick={() => onPickExisting(c)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-md border p-2 text-left transition-colors hover:border-primary/50 hover:bg-accent disabled:pointer-events-none disabled:opacity-50',
                      c.name === highlightName && 'border-primary/60 bg-primary/5 ring-1 ring-primary/30',
                    )}
                  >
                    {c.referenceUrl ? (
                      <img loading="lazy" src={c.referenceUrl} alt={c.name} className="size-9 shrink-0 rounded-full object-cover" />
                    ) : (
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                        {c.name.charAt(0).toUpperCase()}
                      </div>
                    )}
                    <span className="min-w-0 flex-1 truncate text-xs font-medium">{c.name}</span>
                  </button>,
                ])}

              {!rankingPending && characters.length > 0 && filtered.length === 0 && (
                <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">No character named “{query}”</p>
              )}
            </div>

            {/* Outside the scrolling list so it stays reachable however long
                the cast gets. */}
            {named && (
              <div className="border-t p-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={onUnassign}
                  className="flex w-full items-center gap-2.5 rounded-md p-2 text-left transition-colors hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-50"
                >
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full border border-dashed border-destructive/40 text-destructive">
                    <UserRoundX className="size-4" />
                  </div>
                  <span className="text-xs font-medium text-destructive">Unassign</span>
                </button>
              </div>
            )}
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

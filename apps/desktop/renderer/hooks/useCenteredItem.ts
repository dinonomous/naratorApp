import { useEffect, useState, type RefObject } from 'react'

/**
 * The item nearest a scroller's vertical middle: the current slide of a snap
 * carousel, the lit line of a lyrics-style reader. Items are the scroller's
 * descendants matching `selector`, named by their `data-id`.
 *
 * Measured from geometry on every scroll, not from IntersectionObserver
 * events. React replaces an item's element whenever its component changes (the
 * Frames tab renders the edited slide differently from the rest), and an
 * observer left on the old element never fires again: scroll down, then back up
 * without editing, and the selection stayed on the lower panel. Re-observing new
 * elements still left the answer to the order observer events arrived in.
 * Asking "which item is in the middle right now" has no such state; with a few
 * hundred items it is well under a millisecond per scroll event.
 *
 * Null until there are items; callers fall back to the first item.
 */
export function useCenteredItem(scrollerRef: RefObject<HTMLElement | null>, selector: string): string | null {
  const [id, setId] = useState<string | null>(null)

  useEffect(() => {
    const root = scrollerRef.current
    if (!root) return
    const measure = () => {
      const r = root.getBoundingClientRect()
      const middle = r.top + r.height / 2
      let best: HTMLElement | null = null
      let bestDistance = Infinity
      for (const el of root.querySelectorAll<HTMLElement>(selector)) {
        const b = el.getBoundingClientRect()
        const distance = b.top > middle ? b.top - middle : b.bottom < middle ? middle - b.bottom : 0
        if (distance < bestDistance) [best, bestDistance] = [el, distance]
      }
      if (best) setId(best.dataset.id ?? null)
    }
    measure()
    root.addEventListener('scroll', measure, { passive: true })
    // Items that arrive after mount (a list still loading) and a resized pane move the middle without a scroll.
    const added = new MutationObserver(measure)
    added.observe(root, { childList: true, subtree: true })
    const resized = new ResizeObserver(measure)
    resized.observe(root)
    return () => {
      root.removeEventListener('scroll', measure)
      added.disconnect()
      resized.disconnect()
    }
  }, [scrollerRef, selector])

  return id
}

/**
 * Scrolls `scroller` so the item with `data-id={id}` sits in its middle. Only
 * that scroller moves: scrollIntoView would also shift the page's
 * overflow-hidden ancestors, which are scrollable from script.
 */
export function scrollToCenter(scroller: HTMLElement | null, id: string | number) {
  const el = scroller?.querySelector<HTMLElement>(`[data-id="${id}"]`)
  if (!scroller || !el) return
  const s = scroller.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  // An absolute target, not a relative scrollBy: fired again mid-animation
  // (a fast scroll changes the item several times a second) it retargets the
  // one smooth scroll instead of stacking deltas.
  const top = scroller.scrollTop + r.top + r.height / 2 - (s.top + s.height / 2)
  scroller.scrollTo({ top, behavior: 'smooth' })
}

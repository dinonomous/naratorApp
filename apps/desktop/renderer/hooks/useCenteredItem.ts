import { useEffect, useState, type RefObject } from 'react'

/**
 * The item crossing a scroller's vertical middle: the current slide of a snap
 * carousel, the lit line of a lyrics-style reader. Items are the scroller's
 * descendants matching `selector`, named by their `data-id`. `items` is
 * whatever changes when the list does, so new items get observed.
 *
 * Null until something crosses the middle; callers fall back to the first item.
 */
export function useCenteredItem(
  scrollerRef: RefObject<HTMLElement | null>,
  selector: string,
  items: unknown,
): string | null {
  const [id, setId] = useState<string | null>(null)

  useEffect(() => {
    const root = scrollerRef.current
    if (!root) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setId((e.target as HTMLElement).dataset.id ?? null)
      },
      // A thin band across the middle, not the whole viewport.
      { root, rootMargin: '-48% 0px -48% 0px' },
    )
    root.querySelectorAll(selector).forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [scrollerRef, selector, items])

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

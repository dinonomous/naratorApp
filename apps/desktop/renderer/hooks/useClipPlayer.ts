import { useEffect, useRef, useState } from 'react'
import { reportError } from '@/lib/report'

export type ClipState = 'idle' | 'loading' | 'playing'

/**
 * One clip at a time: `toggle(key, url)` plays it and stops whatever else was playing; toggling the playing key
 * stops it. `url` may be a function returning a promise (a preview synthesized on demand), which is `loading`
 * until it answers. Playback stops when the component unmounts.
 */
export function useClipPlayer() {
  const audio = useRef<HTMLAudioElement | null>(null)
  // Bumped on every start and stop, so a preview that answers after the user moved on is dropped.
  const turn = useRef(0)
  const [current, setCurrent] = useState<{ key: string; loading: boolean } | null>(null)

  useEffect(() => () => audio.current?.pause(), [])

  const stop = () => {
    turn.current++
    audio.current?.pause()
    audio.current = null
    setCurrent(null)
  }

  const toggle = async (key: string, url: string | (() => Promise<string>)) => {
    const same = current?.key === key
    stop()
    if (same) return
    const mine = turn.current
    setCurrent({ key, loading: typeof url !== 'string' })
    try {
      const src = typeof url === 'string' ? url : await url()
      if (mine !== turn.current) return
      const el = new Audio(src)
      el.onended = () => mine === turn.current && setCurrent(null)
      audio.current = el
      await el.play()
      if (mine === turn.current) setCurrent({ key, loading: false })
    } catch (err) {
      if (mine !== turn.current) return
      reportError('Playback', err)
      setCurrent(null)
    }
  }

  const stateOf = (key: string): ClipState => (current?.key !== key ? 'idle' : current.loading ? 'loading' : 'playing')
  return { toggle, stateOf, stop }
}

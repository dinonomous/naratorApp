import { useCallback, useEffect, useRef, useState } from 'react'
import type { PlannedClip } from '~/features/video/clipPlan'
import { gainAt, layersAt, type AudioLayerClip } from '~/features/video/audioMix'

/** How far an <audio> element may drift from its computed position before being re-seeked. */
const LAYER_DRIFT_TOLERANCE = 0.35

export interface PlaybackClip extends PlannedClip {
  audioUrl: string | null
}

/** A placed sound plus where to fetch it. */
export interface PlaybackLayer extends AudioLayerClip {
  url: string
  /** Set when the scorer placed this as a music bed; null for a hand-placed sound. */
  musicEmotion: string | null
}

/**
 * The transport: the playhead and the audio, nothing else.
 *
 * Two clocks. Whenever the narration is actually playing its `currentTime`
 * wins — a rAF accumulator drifts against the sound within a minute, and the
 * point of this monitor is that picture and narration line up. The free clock
 * covers the silence a clip opens with (`clip.pause`, which the render inserts
 * with adelay while the picture is already moving).
 */
export function usePlayback(clips: PlaybackClip[], total: number, layers: PlaybackLayer[] = []) {
  const [playhead, setPlayhead] = useState(0)
  const [playing, setPlaying] = useState(false)

  // Ping-ponged so the next clip's wav is fetched and decoded before its
  // boundary, instead of stalling on it.
  const audioA = useRef<HTMLAudioElement | null>(null)
  const audioB = useRef<HTMLAudioElement | null>(null)
  const activeIsA = useRef(true)

  const clipsRef = useRef(clips)
  clipsRef.current = clips
  const totalRef = useRef(total)
  totalRef.current = total
  const playheadRef = useRef(0)
  playheadRef.current = playhead
  const layersRef = useRef(layers)
  layersRef.current = layers

  // One element per layer, kept across ticks so a sound isn't restarted every
  // frame — layers overlap each other and the narration by design.
  const layerAudio = useRef(new Map<number, HTMLAudioElement>())

  if (typeof window !== 'undefined' && !audioA.current) {
    audioA.current = new Audio()
    audioB.current = new Audio()
    for (const el of [audioA.current, audioB.current]) el.preload = 'auto'
  }

  const clipAt = useCallback((t: number) => {
    const list = clipsRef.current
    for (let i = 0; i < list.length; i++) {
      if (t >= list[i].start && t < list[i].start + list[i].duration) return i
    }
    return list.length > 0 ? list.length - 1 : -1
  }, [])

  const stopAudio = useCallback(() => {
    for (const ref of [audioA, audioB]) {
      const el = ref.current
      if (el) {
        el.pause()
        el.currentTime = 0
      }
    }
    for (const el of layerAudio.current.values()) el.pause()
  }, [])

  /** Starts what should sound at `t`, stops what shouldn't. Called every frame. */
  const syncLayers = useCallback((t: number, seeked: boolean) => {
    const sounding = new Map(layersAt(layersRef.current, t).map((a) => [a.layer.id, a]))

    for (const [id, el] of layerAudio.current) {
      if (!sounding.has(id)) {
        el.pause()
        layerAudio.current.delete(id)
      }
    }

    for (const [id, { layer, offset }] of sounding) {
      let el = layerAudio.current.get(id)
      if (!el) {
        el = new Audio((layer as PlaybackLayer).url)
        el.preload = 'auto'
        layerAudio.current.set(id, el)
      }
      // Per FRAME: `gainAt` is the same envelope afade gives the export.
      // (An element caps at 1; higher gains are render-only, as before.)
      el.volume = Math.min(1, Math.max(0, gainAt(layer, t)))
      // Seeking repositions; ordinary playback must not. The drift check is
      // what makes a LOOPING bed work: at the seam `layersAt` returns the
      // wrapped position and the element gets sent back.
      const expected = Math.max(0, offset)
      if (seeked || el.paused || Math.abs(el.currentTime - expected) > LAYER_DRIFT_TOLERANCE) {
        el.currentTime = expected
      }
      if (el.paused) el.play().catch(() => {})
    }
  }, [])

  /** Starts (or reseeks) the audio for whichever clip the playhead is inside. */
  const syncAudio = useCallback(
    (index: number) => {
      const clip = clipsRef.current[index]
      const el = (activeIsA.current ? audioA : audioB).current
      if (!el || !clip?.audioUrl) return
      const into = playheadRef.current - clip.start - clip.pause
      if (into < 0) {
        // Still inside the clip's leading silence — nothing to play yet.
        el.pause()
        return
      }
      if (el.src !== clip.audioUrl) el.src = clip.audioUrl
      el.currentTime = Math.max(0, into)
      el.play().catch(() => {})

      // Warm the other element with whatever comes next.
      const next = clipsRef.current[index + 1]
      const other = (activeIsA.current ? audioB : audioA).current
      if (other && next?.audioUrl && other.src !== next.audioUrl) other.src = next.audioUrl
    },
    [],
  )

  useEffect(() => {
    if (!playing) {
      stopAudio()
      return
    }

    let raf = 0
    let last = performance.now()
    let index = clipAt(playheadRef.current)
    let audioStarted = false

    const tick = () => {
      const now = performance.now()
      const dt = (now - last) / 1000
      last = now

      const clip = clipsRef.current[index]
      const el = (activeIsA.current ? audioA : audioB).current

      let next: number
      if (clip && el && clip.audioUrl && audioStarted && !el.paused) {
        // Audio is the master clock while it runs.
        next = clip.start + clip.pause + el.currentTime
      } else {
        next = playheadRef.current + dt
      }

      if (next >= totalRef.current) {
        playheadRef.current = totalRef.current
        setPlayhead(totalRef.current)
        setPlaying(false)
        return
      }

      // Cross a clip boundary: hand over to the pre-warmed element.
      const nowIndex = clipAt(next)
      if (nowIndex !== index) {
        el?.pause()
        activeIsA.current = !activeIsA.current
        index = nowIndex
        audioStarted = false
      }

      playheadRef.current = next
      setPlayhead(next)
      syncLayers(next, false)

      const cur = clipsRef.current[index]
      if (!audioStarted && cur?.audioUrl && next >= cur.start + cur.pause) {
        audioStarted = true
        syncAudio(index)
      }

      raf = requestAnimationFrame(tick)
    }

    // Starting mid-clip (after a scrub) must resume its audio, not wait for the
    // next boundary.
    const cur = clipsRef.current[index]
    if (cur?.audioUrl && playheadRef.current >= cur.start + cur.pause) {
      audioStarted = true
      syncAudio(index)
    }
    syncLayers(playheadRef.current, true)
    raf = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(raf)
      stopAudio()
    }
  }, [playing, clipAt, syncAudio, stopAudio, syncLayers])

  // Elements outlive a re-render but not the component.
  useEffect(() => {
    const held = layerAudio.current
    return () => {
      for (const el of held.values()) el.pause()
      held.clear()
    }
  }, [])

  const seek = useCallback((t: number) => {
    const clamped = Math.min(totalRef.current, Math.max(0, t))
    playheadRef.current = clamped
    setPlayhead(clamped)
  }, [])

  const currentIndex = clipAt(playhead)

  return {
    playhead,
    playing,
    currentIndex,
    current: clips[currentIndex] ?? null,
    seek,
    toggle: () => setPlaying((p) => !p),
    stop: () => setPlaying(false),
    /** Jump to the head of the clip `direction` away from the current one. */
    step: (direction: -1 | 1) => {
      const next = clips[currentIndex + direction]
      if (next) seek(next.start)
    },
  }
}

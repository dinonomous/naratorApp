import { useEffect, useState } from 'react'

export type ThemePref = 'light' | 'dark' | 'system'

const KEY = 'narator.theme'
const listeners = new Set<() => void>()

/**
 * Runs in <head> before first paint (see _document), so the page never
 * flashes the wrong palette. Kept as a string because it must not depend on
 * the bundle having loaded.
 */
export const THEME_BOOT_SCRIPT = `(function(){try{var t=localStorage.getItem('${KEY}');var d=t==='dark'||(t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d)}catch(e){}})()`

export function readThemePref(): ThemePref {
  try {
    const t = window.localStorage.getItem(KEY)
    return t === 'dark' || t === 'light' ? t : 'system'
  } catch {
    return 'system'
  }
}

function isDark(pref: ThemePref): boolean {
  return pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
}

export function setThemePref(pref: ThemePref): void {
  try {
    window.localStorage.setItem(KEY, pref)
  } catch {
    /* the choice just won't persist */
  }
  document.documentElement.classList.toggle('dark', isDark(pref))
  listeners.forEach((l) => l())
}

/** The saved preference and what it currently resolves to. */
export function useTheme() {
  const [pref, setPref] = useState<ThemePref>('system')
  const [dark, setDark] = useState(false)

  useEffect(() => {
    const sync = () => {
      const p = readThemePref()
      setPref(p)
      setDark(isDark(p))
      if (p === 'system') document.documentElement.classList.toggle('dark', isDark(p))
    }
    sync()
    listeners.add(sync)
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    media.addEventListener('change', sync)
    return () => {
      listeners.delete(sync)
      media.removeEventListener('change', sync)
    }
  }, [])

  return { pref, dark, setPref: setThemePref }
}

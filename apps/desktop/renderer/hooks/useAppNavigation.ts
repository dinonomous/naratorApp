import { useEffect } from 'react'
import { useRouter } from 'next/router'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'

/** Main-initiated in-app navigation (a new-chapter notification opens that series' Chapters tab). */
export function useAppNavigation() {
  const router = useRouter()
  useEffect(() => {
    const sub = getTrpc().system.navigateEvents.subscribe(undefined, {
      onData: (path) => {
        void router.push(path)
      },
      onError: (err) => reportError('Navigation stream', err, { toast: false }),
    })
    return () => sub.unsubscribe()
  }, [router])
}

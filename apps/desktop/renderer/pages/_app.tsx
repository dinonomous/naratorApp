import { useEffect } from 'react'
import type { AppProps } from 'next/app'
import { useRouter } from 'next/router'
import '@fontsource-variable/figtree'
import '@fontsource-variable/geist-mono'
// opsz, not the default wght-only build: titles and captions get their optical sizes.
import '@fontsource-variable/newsreader/opsz.css'
import { AppShell } from '@/components/layout/AppShell'
import { AccountGate } from '@/components/account/AccountGate'
import { ModelDownloadDialog } from '@/components/models/ModelDownloadDialog'
import { Toaster } from '@/components/ui/sonner'
import { UpdateBanner } from '@/components/layout/UpdateBanner'
import { installGlobalReporting, logToMain } from '@/lib/report'
import '../styles/globals.css'

export default function App({ Component, pageProps }: AppProps) {
  const router = useRouter()
  useEffect(installGlobalReporting, [])
  // Where the user is, for the log: the path only, so a slug is visible but a query string never is.
  useEffect(() => {
    const onRoute = (url: string) => logToMain('info', `[nav] ${url.split('?')[0]}`)
    onRoute(window.location.pathname)
    router.events.on('routeChangeComplete', onRoute)
    return () => router.events.off('routeChangeComplete', onRoute)
  }, [router.events])

  return (
    <>
      <AccountGate>
        <AppShell>
          <Component {...pageProps} />
        </AppShell>
        <ModelDownloadDialog />
      </AccountGate>
      <UpdateBanner />
      <Toaster />
    </>
  )
}

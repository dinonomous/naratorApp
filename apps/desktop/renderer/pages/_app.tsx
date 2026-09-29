import type { AppProps } from 'next/app'
import '@fontsource-variable/figtree'
import '@fontsource-variable/geist-mono'
// opsz, not the default wght-only build: titles and captions get their optical sizes.
import '@fontsource-variable/newsreader/opsz.css'
import { AppShell } from '@/components/layout/AppShell'
import { AccountGate } from '@/components/account/AccountGate'
import { ModelDownloadDialog } from '@/components/models/ModelDownloadDialog'
import { Toaster } from '@/components/ui/sonner'
import '../styles/globals.css'

export default function App({ Component, pageProps }: AppProps) {
  return (
    <>
      <AccountGate>
        <AppShell>
          <Component {...pageProps} />
        </AppShell>
        <ModelDownloadDialog />
      </AccountGate>
      <Toaster />
    </>
  )
}

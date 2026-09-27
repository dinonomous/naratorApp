import { Html, Head, Main, NextScript } from 'next/document'
import { THEME_BOOT_SCRIPT } from '@/lib/theme'

export default function Document() {
  return (
    <Html lang="en">
      <Head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  )
}

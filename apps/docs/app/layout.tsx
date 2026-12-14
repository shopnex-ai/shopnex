import './global.css'
import { RootProvider } from 'fumadocs-ui/provider/next'
import type { ReactNode } from 'react'
import { DOCS_URL, social } from '@/lib/og'

const DESCRIPTION = 'Documentation for ShopNex: run a shop, build storefronts and apps.'

export const metadata = {
  metadataBase: new URL(DOCS_URL),
  title: { template: '%s | ShopNex Docs', default: 'ShopNex Docs' },
  description: DESCRIPTION,
  ...social('ShopNex Docs', DESCRIPTION),
  // The site has its own dark theme. This tells the Dark Reader extension to leave it alone, because it rewrites the
  // page before React hydrates and causes hydration mismatch errors in dev.
  other: { 'darkreader-lock': 'true' },
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <RootProvider search={{ options: { type: 'static' } }}>{children}</RootProvider>
      </body>
    </html>
  )
}

import type { MetadataRoute } from 'next'
import { DOCS_URL } from '@/lib/og'

export const dynamic = 'force-static'

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/' }, sitemap: new URL('/sitemap.xml', DOCS_URL).href }
}

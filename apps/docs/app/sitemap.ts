import type { MetadataRoute } from 'next'
import { DOCS_URL } from '@/lib/og'
import { source } from '@/lib/source'

// Static export: written to out/sitemap.xml at build time, so search engines find every docs page
export const dynamic = 'force-static'

export default function sitemap(): MetadataRoute.Sitemap {
  return source.getPages().map((page) => ({ url: new URL(page.url, DOCS_URL).href }))
}

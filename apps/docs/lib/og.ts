export const DOCS_URL = 'https://docs.shopnex.ai'

const image = {
  url: '/og.png',
  width: 1200,
  height: 630,
  alt: 'ShopNex Docs: run a shop, build storefronts and apps',
}

/**
 * Link-preview tags (Open Graph and Twitter) for a page. A route's `openGraph` replaces its parent's instead of merging
 * with it, so every page that sets a title or description passes through here to keep the image.
 */
export function social(title: string, description?: string) {
  return {
    openGraph: { type: 'website' as const, siteName: 'ShopNex Docs', title, description, images: [image] },
    twitter: { card: 'summary_large_image' as const, title, description, images: [image.url] },
  }
}

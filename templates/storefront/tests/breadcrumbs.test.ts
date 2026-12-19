// What a product knows about its collections (`product.collections`) and the breadcrumb trail search engines read
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Collection, Product } from '@shopnex/storefront-sdk'
import { Loader, ProductDrop } from '../src/core/drops'
import { seoTags } from '../src/core/seo'

const collection = (handle: string, title: string) => ({ id: handle, handle, title }) as Collection
const resins = collection('resins', 'Resins')
const sale = collection('sale', 'Sale')
const product = {
  id: 'p1',
  handle: 'clear-resin',
  title: 'Clear resin',
  collectionHandles: ['resins', 'sale', 'gone'],
  variants: [],
  images: [],
  priceRange: { minVariantPrice: { amount: '10', currencyCode: 'EUR' } },
} as unknown as Product

const url = new URL('https://shop.test/products/clear-resin')
const OPEN = '<script type="application/ld+json">'
const CLOSE = '</script>'
const trail = (tags: string[]) => {
  const tag = tags.find((t) => t.includes('BreadcrumbList'))
  return tag && JSON.parse(tag.slice(OPEN.length, -CLOSE.length)).itemListElement.map((i: { name: string }) => i.name)
}

describe('product.collections', () => {
  test('lists the product’s live collections in order, and skips ones that are gone', async () => {
    const loader = new Loader(url)
    loader.collections = async () => [sale, resins]
    const drop = new ProductDrop(product, null, loader)
    const found = (await (drop.collections as unknown as Promise<{ handle: string; url: string }[]>)).map((c) => [
      c.handle,
      c.url,
    ])
    assert.deepEqual(found, [
      ['resins', '/collections/resins'],
      ['sale', '/collections/sale'],
    ])
  })

  test('is empty where the page has no loader to look them up', () => {
    assert.deepEqual(new ProductDrop(product).collections, [])
  })
})

describe('BreadcrumbList', () => {
  test('a product goes through its collection, else straight from home', () => {
    const withCollection = seoTags({ template: 'product', product }, url, null, false, resins)
    assert.deepEqual(trail(withCollection), ['Home', 'Resins', 'Clear resin'])
    const without = seoTags({ template: 'product', product }, url, null, false, null)
    assert.deepEqual(trail(without), ['Home', 'Clear resin'])
  })

  test('a collection page is home › the collection; the catalog and a search have none', () => {
    const page = (collection: Collection | null, search: string | null) =>
      ({ template: 'collection', collection, products: [], pageInfo: {}, sort: null, search, filters: {} }) as never
    const at = new URL('https://shop.test/collections/resins')
    assert.deepEqual(trail(seoTags(page(resins, null), at, null, false, resins)), ['Home', 'Resins'])
    assert.equal(trail(seoTags(page(null, null), at, null, false, null)), undefined)
    assert.equal(trail(seoTags(page(resins, 'glue'), at, null, false, resins)), undefined)
  })

  test('the first item is the theme’s word for home in the visitor’s language, "Home" where the theme has none', () => {
    const page = { template: 'product', product } as never
    assert.deepEqual(trail(seoTags(page, url, null, false, resins, 'Accueil')), ['Accueil', 'Resins', 'Clear resin'])
    assert.deepEqual(trail(seoTags(page, url, null, false, resins, undefined)), ['Home', 'Resins', 'Clear resin'])
  })
})

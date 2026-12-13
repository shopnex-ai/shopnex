// `image_url` with a width: server-stored files get ?width=, other URLs stay as they are
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createLiquid } from '../src/core/liquid'

const dir = new URL('../themes/shopco', import.meta.url).pathname
const local = 'https://shop.test/api/files/default/a1b2.png'
const render = async (template: string, src = local) => {
  return createLiquid('shopco', dir).parseAndRender(template, { src, request: { origin: 'https://shop.test' } })
}

describe('image_url', () => {
  test('without a width it is the plain absolute URL', async () => {
    assert.equal(await render('{{ src | image_url }}'), local)
    assert.equal(await render('{{ "/api/files/default/a1b2.png" | image_url }}'), local)
  })
  test('width: adds ?width= to files stored on the server', async () => {
    assert.equal(await render('{{ src | image_url: width: 600 }}'), `${local}?width=600`)
    assert.equal(await render('{{ src | image_url: 600 }}'), `${local}?width=600`)
  })
  test('ignores a width that is not a positive number', async () => {
    assert.equal(await render('{{ src | image_url: width: 0 }}'), local)
    assert.equal(await render('{{ src | image_url: width: "big" }}'), local)
  })
  test('leaves other URLs (S3, a CDN) alone', async () => {
    const s3 = 'https://bucket.s3.example.com/default/a1b2.png'
    assert.equal(await render('{{ src | image_url: width: 600 }}', s3), s3)
  })
})

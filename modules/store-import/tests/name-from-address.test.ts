// A store with no name of its own reports its address; the import turns that into a readable shop name.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nameFromAddress } from '../src/brand'

test('an address becomes a readable name', () => {
  assert.equal(nameFromAddress('alinda-decor.myshopify.com'), 'Alinda Decor')
  assert.equal(nameFromAddress('www.signaturelux.com.au'), 'Signaturelux')
  assert.equal(nameFromAddress('https://shop.example.com/'), 'Shop')
})

test('a real name is left alone', () => {
  assert.equal(nameFromAddress('Allbirds'), 'Allbirds')
  assert.equal(nameFromAddress('Mr. Bean’s Shop'), 'Mr. Bean’s Shop')
})

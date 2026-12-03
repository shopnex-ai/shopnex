import { describe, expect, it } from 'vitest'
import { nameFromAddress } from '../src/brand'

describe('nameFromAddress', () => {
  it('turns an address into a readable name', () => {
    expect(nameFromAddress('alinda-decor.myshopify.com')).toBe('Alinda Decor')
    expect(nameFromAddress('www.signaturelux.com.au')).toBe('Signaturelux')
    expect(nameFromAddress('https://shop.example.com/')).toBe('Shop')
  })
  it('leaves a real name alone', () => {
    expect(nameFromAddress('Allbirds')).toBe('Allbirds')
    expect(nameFromAddress('Mr. Bean’s Shop')).toBe('Mr. Bean’s Shop')
  })
})

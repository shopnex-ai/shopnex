// The checkout in the buyer's language: which language it speaks, and that every translation covers the English text.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { flattenMessages } from '@shopnex/storefront-sdk/i18n'
import { buyerIn } from '../src/screens/checkout/buyer-schema'
import { bundledCheckoutText, checkoutKeys, checkoutLanguage, checkoutText } from '../src/screens/checkout/i18n'
import de from '../src/screens/checkout/locales/de.json'
import en from '../src/screens/checkout/locales/en.json'
import es from '../src/screens/checkout/locales/es.json'
import fr from '../src/screens/checkout/locales/fr.json'

const shop = { shopLanguage: 'en', published: ['fr', 'pt-BR'] }

describe('the checkout language', () => {
  test('is the one the storefront asked for, when the shop publishes it', () => {
    assert.equal(checkoutLanguage({ ...shop, asked: 'fr' }), 'fr')
    assert.equal(checkoutLanguage({ ...shop, asked: 'FR' }), 'fr')
    assert.equal(checkoutLanguage({ ...shop, asked: 'pt-br' }), 'pt-BR')
    assert.equal(checkoutLanguage({ ...shop, asked: 'de' }), 'en')
  })

  test('else the first browser language the shop publishes, else the shop’s own', () => {
    assert.equal(checkoutLanguage({ ...shop, acceptLanguage: 'de-DE,fr-CA;q=0.8,en;q=0.5' }), 'fr')
    assert.equal(checkoutLanguage({ ...shop, acceptLanguage: 'de-DE,*;q=0.1' }), 'en')
    assert.equal(checkoutLanguage({ ...shop, shopLanguage: 'de', acceptLanguage: 'ja' }), 'de')
    assert.equal(checkoutLanguage({ ...shop, asked: 'ja', acceptLanguage: 'fr' }), 'fr')
    assert.equal(checkoutLanguage({ ...shop }), 'en')
  })
})

describe('the checkout text', () => {
  test('every translation has exactly the English keys', () => {
    const keys = Object.keys(flattenMessages(en)).sort()
    for (const [name, locale] of Object.entries({ fr, de, es }))
      assert.deepEqual(Object.keys(flattenMessages(locale)).sort(), keys, name)
  })

  test('every translation keeps the placeholders of the English text', () => {
    const names = (text: unknown) =>
      String(text)
        .match(/\{\{\s*\w+\s*\}\}/g)
        ?.sort() ?? []
    const source = flattenMessages(en)
    for (const [name, locale] of Object.entries({ fr, de, es }))
      for (const [key, text] of Object.entries(flattenMessages(locale)))
        assert.deepEqual(names(text), names(source[key]), `${name}: ${key}`)
  })

  test('reads in the language, its base language, and English for a language with no text', () => {
    assert.equal(checkoutText('fr')('form.placeOrder'), 'Passer la commande')
    assert.equal(checkoutText('fr-CA')('form.placeOrder'), 'Passer la commande')
    assert.equal(checkoutText('ja')('form.placeOrder'), 'Place order')
    assert.equal(checkoutText('de')('confirmation.thanksName', { name: 'Ana' }), 'Vielen Dank, Ana!')
    assert.equal(checkoutText('en')('nope'), 'nope')
  })

  test('the shop’s own wording goes over ours, key by key, with placeholders filled in', () => {
    const say = checkoutText('fr', {
      'form.placeOrder': 'Finaliser l’achat',
      'confirmation.thanksName': 'Bravo {{ name }} !',
    })
    assert.equal(say('form.placeOrder'), 'Finaliser l’achat')
    assert.equal(say('confirmation.thanksName', { name: 'Claire' }), 'Bravo Claire !')
    // Everything it doesn't word reads as the checkout ships it
    assert.equal(say('form.contact'), 'Contact')
    assert.equal(say('form.payment'), 'Paiement')
    // The shop's English wording doesn't leak into another language
    assert.equal(checkoutText('de')('form.placeOrder'), 'Bestellung aufgeben')
  })

  test('the admin can list every text and what the checkout says by itself', () => {
    assert.ok(checkoutKeys.length > 50)
    assert.ok(checkoutKeys.includes('form.placeOrder'))
    assert.equal(bundledCheckoutText('fr', 'form.placeOrder'), 'Passer la commande')
    assert.equal(bundledCheckoutText('ja', 'form.placeOrder'), 'Place order')
  })

  test('the form’s messages follow the language', () => {
    // What the form submits: every field, the ones left empty as ''
    const blank = { firstName: '', company: '', address2: '', province: '', phone: '', note: '', shippingRateId: '' }
    const ok = {
      ...blank,
      email: 'a@b.fr',
      lastName: 'Dupont',
      address1: '1 rue X',
      city: 'Paris',
      countryCode: 'FR',
      zip: '75001',
      paymentMethodId: crypto.randomUUID(),
    }
    const bad = { ...ok, email: 'x', lastName: '', address1: '', city: '', paymentMethodId: 'x' }
    const messages = (language: string) => {
      const result = buyerIn(checkoutText(language)).safeParse(bad)
      return result.success ? [] : result.error.issues.map((i) => i.message)
    }
    assert.ok(messages('fr').includes('Saisissez un nom'))
    const zip = buyerIn(checkoutText('fr')).safeParse({ ...ok, zip: '1' })
    assert.deepEqual(zip.success ? [] : zip.error.issues.map((i) => i.message), ['Saisissez un code postal valide'])
    assert.ok(messages('en').includes('Enter a last name'))
  })
})

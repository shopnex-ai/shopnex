// The customer account pages in the visitor's language: core's texts, the theme's own over them.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { flattenMessages } from '@shopnex/storefront-sdk/i18n'
import de from '../src/core/account-locales/de.json'
import en from '../src/core/account-locales/en.json'
import es from '../src/core/account-locales/es.json'
import fr from '../src/core/account-locales/fr.json'
import { accountPage, loginCodeForm, loginEmailForm, orderPage } from '../src/core/account-pages'
import { accountText } from '../src/core/account-text'

describe('the account texts', () => {
  test('every translation has exactly the English keys and placeholders', () => {
    const source = flattenMessages(en)
    const names = (text: unknown) =>
      String(text)
        .match(/\{\{\s*\w+\s*\}\}/g)
        ?.sort() ?? []
    for (const [name, locale] of Object.entries({ fr, de, es })) {
      const own = flattenMessages(locale)
      assert.deepEqual(Object.keys(own).sort(), Object.keys(source).sort(), name)
      for (const [key, text] of Object.entries(own))
        assert.deepEqual(names(text), names(source[key]), `${name}: ${key}`)
    }
  })

  test('read in the language, its base, and English; a theme’s own words win', () => {
    assert.equal(accountText('fr')('customer.login.title'), 'Se connecter')
    assert.equal(accountText('fr-CA')('customer.login.title'), 'Se connecter')
    assert.equal(accountText('ja')('customer.login.title'), 'Sign in')
    assert.equal(accountText('fr', { 'customer.login.title': 'Bienvenue' })('customer.login.title'), 'Bienvenue')
    assert.equal(accountText('fr', { 'customer.login.title': 'Bienvenue' })('customer.login.email'), 'E-mail')
  })
})

describe('the account pages', () => {
  const say = accountText('fr')

  test('the sign-in forms speak the language and still escape what they show', () => {
    const email = loginEmailForm({ next: '/account', error: 'customer.errors.invalidEmail' }, say)
    assert.match(email, /<h1>Se connecter<\/h1>/)
    assert.match(email, /Recevoir un code par e-mail/)
    assert.match(email, /Saisissez une adresse e-mail valide\./)
    const code = loginCodeForm({ email: '<b>a@b.c</b>', next: '/account' }, say)
    assert.match(code, /à <strong>&#60;b&#62;a@b\.c&#60;\/b&#62;<\/strong>\./)
    assert.ok(!code.includes('\u0001'))
  })

  const order = {
    id: 'o1',
    orderNumber: 1001,
    createdAt: '2026-03-05T10:00:00Z',
    cancelledAt: null,
    financialStatus: 'paid',
    fulfillmentStatus: 'fulfilled',
    paymentInstructions: null,
    paymentMethod: null,
    fulfillments: [],
    lines: [],
    shippingAddress: null,
    subtotalPrice: { amountMinor: 1000, currencyCode: 'EUR' },
    totalDiscounts: { amountMinor: 0, currencyCode: 'EUR' },
    shippingPrice: { amountMinor: 0, currencyCode: 'EUR' },
    totalTax: { amountMinor: 0, currencyCode: 'EUR' },
    totalPrice: { amountMinor: 1000, currencyCode: 'EUR' },
  } as unknown as Parameters<typeof orderPage>[0]

  test('an order shows its status, date and totals in the language', () => {
    const html = orderPage(order, say, 'fr')
    assert.match(html, /Commande n° 1001/)
    assert.match(html, /Expédiée/)
    assert.match(html, /Passée le 5 mars 2026/)
    assert.match(html, /Sous-total/)
    assert.match(orderPage({ ...order, cancelledAt: '2026-03-06T10:00:00Z' }, say, 'fr'), /Annulée/)
    // A status no text exists for shows as it is
    assert.match(orderPage({ ...order, financialStatus: 'mystery' } as never, say, 'fr'), />mystery</)
  })

  test('the account page lists orders and says what happened', () => {
    const html = accountPage(
      {
        customer: { email: 'a@b.c', name: 'Ana', phone: null } as never,
        orders: [order as never],
        nextCursor: 'x',
        notice: 'customer.account.saved',
      },
      say,
      'fr',
    )
    for (const text of [
      'Votre compte',
      'Vos informations ont été enregistrées.',
      'Commandes plus anciennes',
      'Connecté en tant que a@b.c',
      'Enregistrer',
    ])
      assert.ok(html.includes(text), text)
  })
})

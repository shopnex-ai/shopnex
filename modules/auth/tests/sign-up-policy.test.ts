// Who may create an account when sign-up is by invitation (the default): a pending, unexpired invitation for that address, or
// server code that says so (setup, scripts). Open sign-up is another process's configuration: see open-signup-limits.test.ts.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { shops, user } from '@shopnex/core/schema'

// Set before the modules load: they read these when first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET ??= 'sign-up-policy-test-secret-0123456789'
delete process.env.TENANCY_MODE
delete process.env.OPEN_SIGNUP

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
const { shopInvitations } = await import('@shopnex/tenancy/schema')
requireEmbeddedDatabase()
const signUpPolicy = await import('../src/sign-up-policy')
const { assertSignUpAllowed, createShopForNewAccount, withSignUpAllowed } = signUpPolicy
const { eq } = await import('drizzle-orm')
const { APIError } = await import('better-auth/api')

const SHOP = 'default'
let invitations = 0
const INVITER = 'sign-up-policy-inviter'
const forbidden = (e: unknown) =>
  e instanceof APIError && e.status === 'FORBIDDEN' && /by invitation only/.test(e.message)

const invite = (patch: Partial<typeof shopInvitations.$inferInsert> = {}) =>
  db.insert(shopInvitations).values({
    id: `inv-${String(++invitations)}`,
    organizationId: SHOP,
    email: 'invited@example.com',
    role: 'admin',
    status: 'pending',
    expiresAt: new Date(Date.now() + 3600_000),
    inviterId: INVITER,
    ...patch,
  })

before(async () => {
  await prepareDatabase()
  await db.insert(user).values({ id: INVITER, name: 'Inviter', email: 'inviter@example.com' }).onConflictDoNothing()
})
beforeEach(() => db.delete(shopInvitations).where(eq(shopInvitations.organizationId, SHOP)))
after(() => {
  // The embedded database keeps the process alive
  setImmediate(() => process.exit())
})

describe('assertSignUpAllowed, by invitation', () => {
  test('refuses an address nobody invited', async () => {
    await assert.rejects(assertSignUpAllowed('stranger@example.com'), forbidden)
  })

  test('lets in an address with a pending invitation, whatever the case', async () => {
    await invite({ email: 'Invited@Example.com' })
    await assertSignUpAllowed('invited@example.com')
    await assertSignUpAllowed('INVITED@EXAMPLE.COM')
  })

  test('an invitation that expired, was accepted or was cancelled is no invitation', async () => {
    await invite({ expiresAt: new Date(Date.now() - 1000) })
    await assert.rejects(assertSignUpAllowed('invited@example.com'), forbidden)
    await db.delete(shopInvitations).where(eq(shopInvitations.organizationId, SHOP))
    for (const status of ['accepted', 'canceled', 'rejected']) {
      await invite({ status })
      await assert.rejects(assertSignUpAllowed('invited@example.com'), forbidden, status)
      await db.delete(shopInvitations).where(eq(shopInvitations.organizationId, SHOP))
    }
  })

  test('an invitation is for that address only', async () => {
    await invite()
    await assert.rejects(assertSignUpAllowed('someone-else@example.com'), forbidden)
  })

  test('withSignUpAllowed lets any address in, only inside it', async () => {
    await withSignUpAllowed(() => assertSignUpAllowed('anyone@example.com'))
    await withSignUpAllowed(async () => {
      await Promise.resolve()
      await assertSignUpAllowed('anyone@example.com')
    })
    await assert.rejects(assertSignUpAllowed('anyone@example.com'), forbidden)
  })
})

describe('createShopForNewAccount, by invitation', () => {
  test('makes no shop: an invited person joins the shop that invited them', async () => {
    const before = await db.select().from(shops)
    await createShopForNewAccount({ id: INVITER, email: 'invited@example.com' })
    assert.equal((await db.select().from(shops)).length, before.length)
  })
})

describe('assertSignUpMatchesIntent, what the page was doing', () => {
  const { assertSignUpMatchesIntent, NO_ACCOUNT_MESSAGE, INVITATION_OTHER_ADDRESS_MESSAGE } = signUpPolicy
  const refused = (message: string) => (e: unknown) =>
    e instanceof APIError && e.status === 'FORBIDDEN' && e.message === message

  test('login never creates an account', async () => {
    await assert.rejects(
      assertSignUpMatchesIntent('invited@example.com', { kind: 'login' }),
      refused(NO_ACCOUNT_MESSAGE),
    )
  })

  test('sign-up and no intent at all leave the decision to the sign-up policy', async () => {
    await assertSignUpMatchesIntent('anyone@example.com', { kind: 'signup' })
    await assertSignUpMatchesIntent('anyone@example.com', {})
  })

  test('an invitation page only creates the account the invitation was sent to, whatever the case', async () => {
    await invite({ id: 'inv-for-match', email: 'Invited@Example.com' })
    await assertSignUpMatchesIntent('invited@example.com', { kind: 'invite', invitationId: 'inv-for-match' })
    await assert.rejects(
      assertSignUpMatchesIntent('other@example.com', { kind: 'invite', invitationId: 'inv-for-match' }),
      refused(INVITATION_OTHER_ADDRESS_MESSAGE),
    )
  })

  test('an invitation that is gone is left to the sign-up policy, which refuses a stranger', async () => {
    await assertSignUpMatchesIntent('other@example.com', { kind: 'invite', invitationId: 'no-such-invitation' })
    await assert.rejects(assertSignUpAllowed('other@example.com'), forbidden)
  })

  test('server code that opts in (setup, scripts) is never held to a page intent', async () => {
    await withSignUpAllowed(() => assertSignUpMatchesIntent('anyone@example.com', { kind: 'login' }))
  })
})

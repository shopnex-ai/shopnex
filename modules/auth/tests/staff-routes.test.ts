// Who may change staff is decided in the staff API (@shopnex/tenancy staff.ts). The organization plugin has routes of its
// own for the same work that know none of those rules, so over HTTP they are closed: a shop admin cannot add, promote or
// remove another admin through them, and the staff API still can.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

// Set before the modules load: they read these when first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.TENANCY_MODE = 'multi'
process.env.OPEN_SIGNUP = 'true'
process.env.SHOPNEX_SECRET ??= 'staff-routes-test-secret-0123456789'
process.env.APP_URL = 'http://localhost:3000'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { auth } = await import('../src')
const { shopMembers, shopInvitations } = await import('@shopnex/tenancy/schema')
const { staffService: staff } = await import('@shopnex/tenancy')
const { and, eq } = await import('drizzle-orm')

before(prepareDatabase)
after(() => {
  // The embedded database keeps the process alive
  setImmediate(() => process.exit())
})

const PASSWORD = 'correct-horse-battery'
const ORIGIN = 'http://localhost:3000'

async function signUp(email: string) {
  const { user } = await auth.api.signUpEmail({ body: { name: email, email, password: PASSWORD } })
  return user.id
}

async function cookieOf(email: string) {
  const { headers } = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true })
  return headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

const post = (path: string, cookie: string, body: unknown) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
      body: JSON.stringify(body),
    }),
  )

describe('the organization plugin cannot change staff', () => {
  let shopId = ''
  let adminCookie = ''
  let memberId = ''
  let rivalMemberId = ''
  let invitationId = ''

  before(async () => {
    const ownerId = await signUp('owner@example.com')
    const [owned] = await db.select().from(shopMembers).where(eq(shopMembers.userId, ownerId))
    shopId = owned!.organizationId
    const adminId = await signUp('admin@example.com')
    const memberUserId = await signUp('member@example.com')
    const rivalId = await signUp('rival@example.com')
    // The people the owner has made staff of this shop, as the staff API does
    await db.insert(shopMembers).values({ id: 'm-admin', organizationId: shopId, userId: adminId, role: 'admin' })
    await db
      .insert(shopMembers)
      .values({ id: 'm-member', organizationId: shopId, userId: memberUserId, role: 'member' })
    await db.insert(shopMembers).values({ id: 'm-rival', organizationId: shopId, userId: rivalId, role: 'admin' })
    memberId = 'm-member'
    rivalMemberId = 'm-rival'
    const invitation = await staff.invite(
      shopId,
      { userId: ownerId, role: 'owner', superAdmin: false },
      { email: 'pending@example.com', role: 'member' },
      7,
    )
    invitationId = invitation.id
    adminCookie = await cookieOf('admin@example.com')
    assert.ok(adminCookie, 'the admin has a session')
  })

  const roleOf = async (id: string) => (await db.select().from(shopMembers).where(eq(shopMembers.id, id)))[0]?.role

  test('an admin cannot invite an admin', async () => {
    const res = await post('/organization/invite-member', adminCookie, {
      email: 'planted@example.com',
      role: 'admin',
      organizationId: shopId,
    })
    assert.equal(res.status, 403)
    const rows = await db.select().from(shopInvitations).where(eq(shopInvitations.email, 'planted@example.com'))
    assert.equal(rows.length, 0, 'no invitation was made')
  })

  test('an admin cannot promote a member', async () => {
    const res = await post('/organization/update-member-role', adminCookie, {
      memberId,
      role: 'admin',
      organizationId: shopId,
    })
    assert.equal(res.status, 403)
    assert.equal(await roleOf(memberId), 'member')
  })

  test('an admin cannot remove another admin', async () => {
    const res = await post('/organization/remove-member', adminCookie, {
      memberIdOrEmail: rivalMemberId,
      organizationId: shopId,
    })
    assert.equal(res.status, 403)
    assert.equal(await roleOf(rivalMemberId), 'admin')
  })

  test('an admin cannot cancel an invitation', async () => {
    const res = await post('/organization/cancel-invitation', adminCookie, { invitationId })
    assert.equal(res.status, 403)
    const [row] = await db
      .select()
      .from(shopInvitations)
      .where(and(eq(shopInvitations.id, invitationId), eq(shopInvitations.status, 'pending')))
    assert.ok(row, 'still pending')
  })

  test('the rest of the plugin that changes staff or shops is closed too, and what the invitee needs is open', async () => {
    for (const path of [
      '/organization/create',
      '/organization/update',
      '/organization/delete',
      '/organization/leave',
      '/organization/set-active',
    ])
      assert.equal((await post(path, adminCookie, { organizationId: shopId, name: 'x', slug: 'x' })).status, 403, path)
    assert.equal((await post('/organization/accept-invitation', adminCookie, { invitationId: 'nope' })).status, 400)
    const list = await auth.handler(
      new Request(`${ORIGIN}/api/auth/organization/list`, { headers: { origin: ORIGIN, cookie: adminCookie } }),
    )
    assert.equal(list.status, 200)
  })

  test('the staff API still applies its own rules and works', async () => {
    const admin = { userId: 'admin', role: 'admin' as const, superAdmin: false }
    await assert.rejects(staff.updateRole(shopId, admin, memberId, 'admin'), { code: 'FORBIDDEN' })
    await assert.rejects(staff.removeMember(shopId, admin, rivalMemberId), { code: 'FORBIDDEN' })
    const owner = { userId: 'owner', role: 'owner' as const, superAdmin: false }
    await staff.updateRole(shopId, owner, memberId, 'admin')
    assert.equal(await roleOf(memberId), 'admin')
  })
})

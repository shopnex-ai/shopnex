// First-run setup. A fresh install has no users: the admin sends everyone to /admin/setup, where the
// first account is created as platform super admin and owner of the default shop.
// Like WordPress/Ghost, whoever reaches a fresh install first can claim it — finish setup right after deploying.
// Unless SETUP_TOKEN is set: then setup also needs that token (an image or installer prints it to the person who
// made the server), so a stranger who finds the address first cannot take the shop.
import { createHash, timingSafeEqual } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db, withAdvisoryLock } from '@shopnex/db'
import { seedDefaultMenu } from '@shopnex/content'
import { DEFAULT_SHOP_ID, addMember, ensureDefaultShop } from '@shopnex/tenancy'
import { auth } from './index'
import { SUPER_ADMIN_ROLE } from './roles'
import { withSignUpAllowed } from './sign-up-policy'
import { user as userTable } from '@shopnex/core/schema'

export interface SetupInput {
  email: string
  password: string
  token?: string
}

export class SetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SetupError'
  }
}

// Arbitrary app-wide key: serializes concurrent setup attempts (also across processes)
const SETUP_LOCK_KEY = 74_206_001

// Once true it stays true, so only a fresh install pays for the query
let complete = false

export async function isSetupComplete() {
  if (complete) return true
  const [row] = await db.select({ id: userTable.id }).from(userTable).limit(1)
  complete = Boolean(row)
  return complete
}

/** Whether the setup form has to ask for the token */
export const setupTokenRequired = () => Boolean(process.env.SETUP_TOKEN)

function setupTokenMatches(given = '') {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(process.env.SETUP_TOKEN ?? ''))
}

export async function completeSetup(input: SetupInput) {
  return withAdvisoryLock(SETUP_LOCK_KEY, async () => {
    if (await isSetupComplete()) throw new SetupError('Setup is already complete — sign in instead')
    if (setupTokenRequired() && !setupTokenMatches(input.token)) throw new SetupError('The setup token is wrong')

    await ensureDefaultShop()
    // Only on a fresh install, so it never brings back a menu the merchant deleted
    await seedDefaultMenu(db, DEFAULT_SHOP_ID)

    // No name field on the setup form: use the part of the email before the @ (editable in the profile)
    const [local = ''] = input.email.split('@')
    const name = local.slice(0, 100)
    const { user } = await withSignUpAllowed(() =>
      auth.api.signUpEmail({ body: { name, email: input.email, password: input.password } }),
    )
    await db.update(userTable).set({ role: SUPER_ADMIN_ROLE }).where(eq(userTable.id, user.id))
    // First member of the shop, so owner
    await addMember(DEFAULT_SHOP_ID, user.id)

    complete = true
    return user
  })
}

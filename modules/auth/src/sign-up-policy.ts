// Accounts are created only by: the setup wizard, someone with a pending shop invitation, or server code
// that opts in (create-super-admin). With OPEN_SIGNUP=true (multi mode) anyone may sign up and create a shop. Enforced in a Better Auth hook, so it covers email and OAuth sign-up.
import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq, gt, sql } from 'drizzle-orm'
import { APIError } from 'better-auth/api'
import { db } from '@shopnex/db'
import { createShop, getOpenInvitation, isOpenSignup, NEW_SHOP_NAME } from '@shopnex/tenancy'
import type { SignInIntent } from './intent'
import { SIGNUP_LIMIT_MESSAGE, takeGlobalSignup } from './signup-limit'
import { shopInvitations } from '@shopnex/tenancy/schema'

const trusted = new AsyncLocalStorage<true>()

/** Runs `fn` with sign-up allowed for any email (setup, CLI scripts) */
export function withSignUpAllowed<T>(fn: () => Promise<T>) {
  return trusted.run(true, fn)
}

export async function assertSignUpAllowed(email: string) {
  if (trusted.getStore()) return
  if (isOpenSignup) {
    // Anyone may sign up, so cap how many accounts all visitors together can create per hour (every path ends here)
    if (takeGlobalSignup() !== null) throw new APIError('TOO_MANY_REQUESTS', { message: SIGNUP_LIMIT_MESSAGE })
    return
  }
  if (!(await hasPendingInvitation(email)))
    throw new APIError('FORBIDDEN', { message: 'Sign-up is by invitation only. Ask a shop owner to invite you.' })
}

export const NO_ACCOUNT_MESSAGE = 'No account for this address yet. Sign up first, or ask a shop owner to invite you.'
export const INVITATION_OTHER_ADDRESS_MESSAGE =
  'This invitation is for a different email address. Use the Google account it was sent to.'

/**
 * A provider sign-in is about to create an account: does that fit what the person was doing? Login never creates one
 * (it points at sign-up), and an invitation page only creates the account the invitation is for, so picking the wrong
 * Google account can't leave a stray account (or, with open sign-up, a stray shop) behind. Then assertSignUpAllowed.
 */
export async function assertSignUpMatchesIntent(email: string, intent: { kind?: SignInIntent; invitationId?: string }) {
  if (trusted.getStore()) return
  if (intent.kind === 'login') throw new APIError('FORBIDDEN', { message: NO_ACCOUNT_MESSAGE })
  if (intent.kind === 'invite') {
    const invitation = intent.invitationId ? await getOpenInvitation(intent.invitationId) : null
    if (invitation && invitation.email.toLowerCase() !== email.toLowerCase())
      throw new APIError('FORBIDDEN', { message: INVITATION_OTHER_ADDRESS_MESSAGE })
  }
}

async function hasPendingInvitation(email: string) {
  const [invitation] = await db
    .select({ id: shopInvitations.id })
    .from(shopInvitations)
    .where(
      and(
        eq(sql`lower(${shopInvitations.email})`, email.toLowerCase()),
        eq(shopInvitations.status, 'pending'),
        gt(shopInvitations.expiresAt, new Date()),
      ),
    )
    .limit(1)
  return !!invitation
}

// Open sign-up: every new account gets its own shop the moment it exists, whichever way it signed up (email, Google,
// GitHub), so there is no account without a shop to recover from. Not for the setup wizard and scripts (they make the
// shop themselves) or someone with a pending invitation (they join that shop instead).
export async function createShopForNewAccount(user: { id: string; email: string }) {
  if (!isOpenSignup || trusted.getStore() || (await hasPendingInvitation(user.email))) return
  await createShop({ ownerId: user.id, name: NEW_SHOP_NAME })
}

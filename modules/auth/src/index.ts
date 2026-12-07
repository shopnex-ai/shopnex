import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin, oneTap, organization } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import { adminAc, defaultStatements, userAc } from 'better-auth/plugins/admin/access'
import { db } from '@shopnex/db'
import { sessionSecret } from '@shopnex/db/secrets'
import { isMultiTenant, isOpenSignup } from '@shopnex/tenancy'
import type { SocialProvider } from './providers'
import { account, session, verification } from './auth.schema'
import { APIError, createAuthMiddleware, getOAuthState } from 'better-auth/api'
import { assertSignUpAllowed, assertSignUpMatchesIntent, createShopForNewAccount } from './sign-up-policy'
import { INTENT_HEADER, INVITATION_HEADER, isSignInIntent, type SignInIntent } from './intent'
import { SIGNUP_LIMIT_MESSAGE, checkSignupRate, clientIpHeaders } from './signup-limit'
import { INVITATION_EXPIRES_IN_DAYS, SUPER_ADMIN_ROLE } from './roles'
import { shopInvitations, shopMembers } from '@shopnex/tenancy/schema'
import { shops as shopsTable, user as userTable } from '@shopnex/core/schema'

// A provider is enabled only when both its credentials are set. disableImplicitSignUp: a first-time visitor gets an
// account only when the page says so (requestSignUp), so the login page never creates one by accident.
// OAuth callback URL to register: {APP_URL}/api/auth/callback/{provider}
// Platform access control: superadmin gets every admin-plugin permission, regular users none
const ac = createAccessControl(defaultStatements)

const socialProviders = {
  ...(process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET && {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        disableImplicitSignUp: true,
      },
    }),
  ...(process.env.GITHUB_CLIENT_ID &&
    process.env.GITHUB_CLIENT_SECRET && {
      github: {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
        disableImplicitSignUp: true,
      },
    }),
} satisfies BetterAuthOptions['socialProviders']

// Public by design (it is in every Google sign-in URL); the browser needs it to show the One Tap prompt
export const googleClientId =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? process.env.GOOGLE_CLIENT_ID : null

export const enabledSocialProviders = Object.keys(socialProviders) as SocialProvider[]

// The public origin. Left out when APP_URL is unset or empty (a docker compose variable that is not set is an empty
// string): Better Auth then reads the old BETTER_AUTH_URL itself, or works it out from the request
const baseURL = process.env.APP_URL

// What the page said it was doing: One Tap sends headers, the redirect flow carries the same in its OAuth state
async function requestedIntent(ctx: { request?: Request; headers?: Headers } | null) {
  const headers = ctx?.request?.headers ?? ctx?.headers
  const fromHeader = headers?.get(INTENT_HEADER)
  if (isSignInIntent(fromHeader))
    return { kind: fromHeader, invitationId: headers?.get(INVITATION_HEADER) ?? undefined }
  const state = await getOAuthState<{ intent?: unknown; invitationId?: unknown }>().catch(() => null)
  const kind: SignInIntent | undefined = isSignInIntent(state?.intent) ? state.intent : undefined
  return { kind, invitationId: typeof state?.invitationId === 'string' ? state.invitationId : undefined }
}

/**
 * The organization plugin routes that stay open over HTTP: the invitee's side (the admin only calls accept-invitation) and
 * reads. Everything else it has (invite, cancel, change a role, remove, create, update, delete, leave, set-active) is
 * done by the staff API and the shop settings, which hold the rules; those routes know none of them. A route a new
 * Better Auth version adds is closed until it is listed here.
 */
const OPEN_ORGANIZATION_ROUTES = new Set([
  '/organization/accept-invitation',
  '/organization/reject-invitation',
  '/organization/get-invitation',
  '/organization/list-user-invitations',
  '/organization/list-invitations',
  '/organization/list-members',
  '/organization/get-active-member',
  '/organization/get-active-member-role',
  '/organization/get-organization',
  '/organization/get-full-organization',
  '/organization/list',
  '/organization/check-slug',
  '/organization/has-permission',
])

export const auth = betterAuth({
  basePath: '/api/auth',
  secret: sessionSecret(),
  ...(baseURL && { baseURL }),
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: {
      user: userTable,
      session,
      account,
      verification,
      shops: shopsTable,
      shopMembers: shopMembers,
      shopInvitations: shopInvitations,
    },
  }),
  emailAndPassword: { enabled: true },
  // Better Auth limits sign-in and sign-up requests per address (on in production). CLIENT_IP_HEADER says which header
  // carries the address (cf-connecting-ip behind Cloudflare); open sign-up's hourly caps are in the hook below.
  ...(process.env.CLIENT_IP_HEADER && { advanced: { ipAddress: { ipAddressHeaders: clientIpHeaders() } } }),
  hooks: {
    // Better Auth's hook type returns a promise, and a throw here has to reject it, so this stays async without an await
    // eslint-disable-next-line @typescript-eslint/require-await
    before: createAuthMiddleware(async (ctx) => {
      // Staff and shops are managed through ShopNex's own API (@shopnex/tenancy), not the organization plugin's routes
      // (see OPEN_ORGANIZATION_ROUTES). Server code that calls auth.api directly has no request and is not affected.
      if (ctx.request && ctx.path.startsWith('/organization/') && !OPEN_ORGANIZATION_ROUTES.has(ctx.path))
        throw new APIError('FORBIDDEN', { message: 'This is done from the admin' })
      // Open sign-up: the per address cap (signup-limit.ts). Server calls have no request and are not counted.
      if (isOpenSignup && ctx.path === '/sign-up/email' && ctx.request && !checkSignupRate(ctx.request.headers).ok)
        throw new APIError('TOO_MANY_REQUESTS', { message: SIGNUP_LIMIT_MESSAGE })
    }),
  },
  socialProviders,
  databaseHooks: {
    user: {
      // Invitation only (see sign-up-policy). Invitees join their shop by accepting the invitation.
      create: {
        before: async (user, ctx) => {
          await assertSignUpMatchesIntent(user.email, await requestedIntent(ctx))
          await assertSignUpAllowed(user.email)
        },
        after: async (user) => createShopForNewAccount(user),
      },
    },
  },
  plugins: [
    // Google One Tap: the prompt on the login and sign-up pages posts Google's ID token to /one-tap/callback. Goes
    // through the same user hooks as every other sign-up (invitation / open sign-up policy, shop creation). Always
    // registered (a conditional entry would lose the plugin types); without Google credentials the callback just fails.
    oneTap(),
    // Staff only: customers are not users here (@shopnex/customers has their own codes and sessions), and there is no
    // bearer or emailOTP plugin, so no token or code a customer holds can become a staff session
    // Platform role on the user: 'superadmin' can access every shop (plus ban/impersonate users)
    admin({
      ac,
      roles: {
        [SUPER_ADMIN_ROLE]: ac.newRole(adminAc.statements),
        user: ac.newRole(userAc.statements),
      },
      adminRoles: [SUPER_ADMIN_ROLE],
      defaultRole: 'user',
    }),
    // Shops = organizations: membership, roles, invitations, active shop on the session
    organization({
      allowUserToCreateOrganization: isMultiTenant,
      // Invite links (copied from Admin → Staff until email sending exists)
      invitationExpiresIn: INVITATION_EXPIRES_IN_DAYS * 24 * 60 * 60,
      schema: {
        organization: { modelName: 'shops' },
        member: { modelName: 'shopMembers' },
        invitation: { modelName: 'shopInvitations' },
      },
    }),
  ],
})

export type Auth = typeof auth
export type Session = typeof auth.$Infer.Session
export type { SocialProvider } from './providers'
export { INVITATION_EXPIRES_IN_DAYS, SUPER_ADMIN_ROLE, isSuperAdmin } from './roles'
export { withSignUpAllowed } from './sign-up-policy'
export { setActiveShop } from './active-shop'
export { rateLeft, takeRate } from './rate-limit'
export { clientIp } from './signup-limit'

// What the person was doing when they pressed "Continue with Google" (or GitHub). Safe to import from client code.
//
// This only shapes the experience, it is not a security control: sign-up-policy still decides who may have an account,
// whatever intent a request claims (a caller who lies about it gets what the policy gives anyone).
export const SIGN_IN_INTENTS = ['login', 'signup', 'invite'] as const
export type SignInIntent = (typeof SIGN_IN_INTENTS)[number]

/** One Tap posts straight to the API, so its intent travels in headers (the redirect flow uses OAuth state instead) */
export const INTENT_HEADER = 'x-shopnex-intent'
export const INVITATION_HEADER = 'x-shopnex-invitation'

export const isSignInIntent = (value: unknown): value is SignInIntent =>
  typeof value === 'string' && (SIGN_IN_INTENTS as readonly string[]).includes(value)

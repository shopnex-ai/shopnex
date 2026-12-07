import { createAuthClient } from 'better-auth/react'
import { adminClient, oneTapClient, organizationClient } from 'better-auth/client/plugins'

// Same origin as the Next app, so no baseURL needed
export const authClient = createAuthClient({
  plugins: [organizationClient(), adminClient()],
})

/** A client that can show Google One Tap. Separate because the Google client id is only known at run time. */
export const createOneTapClient = (clientId: string) =>
  createAuthClient({ plugins: [oneTapClient({ clientId, context: 'signin' })] })

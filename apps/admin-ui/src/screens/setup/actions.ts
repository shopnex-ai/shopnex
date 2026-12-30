import { publicFn } from '@/lib/server-fn'
import { setupInput } from '@shopnex/auth/contract'
import { completeSetup, setupTokenRequired } from '@shopnex/auth/setup'

export type SetupResult = { error?: string }

export const runSetup = publicFn({ method: 'POST' })
  .validator((values: unknown) => values)
  .handler(async ({ data }): Promise<SetupResult> => {
    const parsed = setupInput.safeParse(data)
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid details' }
    try {
      await completeSetup(parsed.data)
      return {}
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Setup failed' }
    }
  })

// Public on purpose: the setup page asks before anyone has an account. Says only whether a token is needed.
export const getSetupTokenRequired = publicFn({ method: 'GET' }).handler(async () => setupTokenRequired())

import { defineError } from '@shopnex/kit'

// Domain error; each code's status is the one the Admin API answers with
export const AutomationError = defineError('AutomationError', {
  TOO_MANY: 'CONFLICT',
})
export type AutomationError = InstanceType<typeof AutomationError>

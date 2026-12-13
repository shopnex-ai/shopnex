// What the buyer gives at checkout. The form validates with it in the browser and `placeOrder` again on the
// server, so both reject exactly the same input.
import { z } from 'zod'
import { checkoutText, type Say } from './i18n'

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || undefined)
// Tax and carrier quotes depend on the state here; elsewhere it is optional
export const REGION_REQUIRED = ['US', 'CA', 'AU']
export const regionRequired = (countryCode: string) => REGION_REQUIRED.includes(countryCode)

// Postal code shapes for the main countries, matched case-insensitively and loosely (a space or dash is optional).
// Countries not listed take any code, or none: a wrong guess would turn away a real address.
const POSTAL_CODES: Record<string, RegExp> = {
  US: /^\d{5}(-?\d{4})?$/,
  CA: /^[A-Z]\d[A-Z][ -]?\d[A-Z]\d$/i,
  GB: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i,
  AU: /^\d{4}$/,
  NZ: /^\d{4}$/,
  DE: /^\d{5}$/,
  FR: /^\d{5}$/,
  ES: /^\d{5}$/,
  IT: /^\d{5}$/,
  NL: /^\d{4} ?[A-Z]{2}$/i,
  BE: /^\d{4}$/,
  AT: /^\d{4}$/,
  CH: /^\d{4}$/,
  SE: /^\d{3} ?\d{2}$/,
  DK: /^\d{4}$/,
  NO: /^\d{4}$/,
  PL: /^\d{2}-?\d{3}$/,
  JP: /^\d{3}-?\d{4}$/,
  IN: /^\d{6}$/,
  BR: /^\d{5}-?\d{3}$/,
  MX: /^\d{5}$/,
}
/** The country uses postal codes we know the shape of, so one is required */
export const postalCodeRequired = (countryCode: string) => countryCode in POSTAL_CODES

/** The shop's rules for the buyer's optional fields (Settings → General → Checkout fields) */
export type FieldRules = { phone: FieldRule; company: FieldRule; address2: FieldRule }
type FieldRule = 'hidden' | 'optional' | 'required'
const ALL_OPTIONAL: FieldRules = { phone: 'optional', company: 'optional', address2: 'optional' }

/** The schema with its messages in a language (English by default), and the fields the shop requires */
export const buyerIn = (say: Say, fields: FieldRules = ALL_OPTIONAL) =>
  z
    .object({
      email: z.email(say('validation.email')),
      firstName: optional(100),
      lastName: z.string().trim().min(1, say('validation.lastName')).max(100),
      company: optional(200),
      address1: z.string().trim().min(1, say('validation.address')).max(200),
      address2: optional(200),
      city: z.string().trim().min(1, say('validation.city')).max(100),
      province: optional(100),
      countryCode: z.string().regex(/^[A-Z]{2}$/, say('validation.country')),
      zip: optional(20),
      phone: optional(40),
      // A flat rate's id, or carrier:{service}:{code} for a carrier service's live rate
      shippingRateId: z.string().max(200).optional(),
      // The chosen pickup point (JSON, as the carrier app listed it) when the rate needs one; the server checks it
      pickupPoint: z.string().max(4000).optional(),
      paymentMethodId: z.uuid(say('validation.paymentMethod')),
      note: optional(1000),
    })
    .superRefine((value, ctx) => {
      for (const name of ['company', 'address2', 'phone'] as const)
        if (fields[name] === 'required' && !value[name])
          ctx.addIssue({ code: 'custom', path: [name], message: say(`validation.${name}`) })
      if (regionRequired(value.countryCode) && !value.province)
        ctx.addIssue({ code: 'custom', path: ['province'], message: say('validation.region') })
      const pattern = POSTAL_CODES[value.countryCode]
      if (pattern && !(value.zip && pattern.test(value.zip))) {
        const kind = value.countryCode === 'US' ? 'zip' : 'postal'
        ctx.addIssue({
          code: 'custom',
          path: ['zip'],
          message: say(value.zip ? `validation.${kind}Invalid` : `validation.${kind}Missing`),
        })
      }
    })
export const buyer = buyerIn(checkoutText('en'))
export const checkoutFieldNames = Object.keys(buyer.shape)

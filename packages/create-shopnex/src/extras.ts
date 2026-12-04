import { UsageError } from '@shopnex/cli-core/errors'

/** An optional app create-shopnex can start next to the shop (--with <name>): its own server, in the bundle's apps/ folder */
export type Extra = {
  name: string
  label: string
  /** The folder in the bundle's apps/ and in the shop folder's apps/ (where it keeps its data) */
  dir: string
  port: number
  /** The variable that holds the app's public address, for the app and for the admin (which registers it when it is set) */
  urlEnv: string
  /** The variable that holds the app's private key, next to its address: the app's identity */
  keyEnv: string
  /** Keeps tables of its own: gets a schema in the shop's PostgreSQL (APP_DATABASE_URL) */
  database?: boolean
}

export const extras: Extra[] = [
  { name: 'stripe', label: 'Stripe', dir: 'stripe', port: 4600, urlEnv: 'STRIPE_APP_URL', keyEnv: 'STRIPE_APP_KEY' },
  { name: 'cashfree', label: 'Cashfree', dir: 'cashfree', port: 5200, urlEnv: 'CASHFREE_APP_URL', keyEnv: 'CASHFREE_APP_KEY' },
  {
    name: 'cj',
    label: 'CJ Dropshipping',
    dir: 'cj-dropshipping',
    port: 4700,
    urlEnv: 'CJ_DROPSHIPPING_APP_URL',
    keyEnv: 'CJ_DROPSHIPPING_APP_KEY',
    database: true,
  },
  { name: 'shippo', label: 'Shippo', dir: 'shippo', port: 4900, urlEnv: 'SHIPPO_APP_URL', keyEnv: 'SHIPPO_APP_KEY' },
  {
    name: 'reviews',
    label: 'Reviews',
    dir: 'reviews',
    port: 5100,
    urlEnv: 'REVIEWS_APP_URL',
    keyEnv: 'REVIEWS_APP_KEY',
    database: true,
  },
]

/**
 * The apps to start: all of them by default, only the --with ones when given, none with --no-apps. The same choice
 * decides the ports checked, the keys made and the addresses the admin is told.
 */
export function selectExtras(options: { with: string[]; noApps: boolean }, list: Extra[] = extras): Extra[] {
  if (options.noApps) return []
  const picked = pickExtras(options.with, list)
  return picked.length ? picked : list
}

/** --with stripe,cj (and --with stripe --with cj) → the apps, once each; unknown names are usage errors */
export function pickExtras(values: string[] | undefined, list: Extra[] = extras): Extra[] {
  const names = (values ?? []).flatMap((value) => value.split(',')).map((name) => name.trim().toLowerCase())
  const picked: Extra[] = []
  for (const name of names.filter(Boolean)) {
    const found = list.find((extra) => extra.name === name)
    if (!found)
      throw new UsageError(`Unknown app "${name}" for --with. Available: ${list.map((e) => e.name).join(', ')}.`)
    if (!picked.includes(found)) picked.push(found)
  }
  return picked
}

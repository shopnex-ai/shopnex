// The shop's Cashfree connection: what is remembered about it, and the two secrets that are not.
//
// The connection record holds no secret. The client id and secret go through shop.data.setSecret, which seals them
// with this app's own key, and a rotated key makes them unreadable on purpose rather than silently wrong.
import type { ShopContext } from '@shopnex/app'

export const CLIENT_ID = 'cashfree_client_id'
export const CLIENT_SECRET = 'cashfree_client_secret'
const CONNECTION = 'cashfree'

export type Environment = 'sandbox' | 'production'

/** What the app remembers about a shop's connection. No secret: those live in the sealed keys only */
export type Connection = {
  environment: Environment
  /** Enough of the client id to recognise it, never enough to use it */
  clientIdHint: string
  /** Whether Cashfree was actually asked and accepted the keys */
  verified: boolean
}

export const readConnection = (shop: ShopContext) => shop.data.get<Connection>(CONNECTION).catch(() => null)

export const writeConnection = (shop: ShopContext, connection: Connection) => shop.data.set(CONNECTION, connection)

export const readClientId = (shop: ShopContext) => shop.data.getSecret(CLIENT_ID)
export const readClientSecret = (shop: ShopContext) => shop.data.getSecret(CLIENT_SECRET)

/** The last four characters of a client id, which is all the page ever shows of it */
export const hint = (clientId: string) => (clientId.length <= 4 ? '••••' : `••••${clientId.slice(-4)}`)

/**
 * The keys to use, or null when the shop has never connected. A connection record without a readable secret is not
 * a connection: a rotated app key must show as "not connected" rather than as ready with a call that will throw.
 */
export async function credentialsFor(
  shop: ShopContext,
): Promise<{ environment: Environment; clientId: string; clientSecret: string } | null> {
  const [connection, clientId, clientSecret] = await Promise.all([
    readConnection(shop),
    readClientId(shop),
    readClientSecret(shop),
  ])
  if (!connection || !clientId || !clientSecret) return null
  return { environment: connection.environment, clientId, clientSecret }
}

/** Whether payments can be taken: the keys were proven, and they can still be read */
export async function isReady(shop: ShopContext): Promise<boolean> {
  const [connection, credentials] = await Promise.all([readConnection(shop), credentialsFor(shop)])
  return Boolean(connection?.verified && credentials)
}

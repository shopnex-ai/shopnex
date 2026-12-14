// Outbound requests to addresses a merchant typed in (webhook endpoints, storage buckets): in multi-tenant
// mode they must not reach the platform's own network.
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'

const privateRanges = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // includes cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  privateRanges.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const) {
  privateRanges.addSubnet(net, prefix, 'ipv6')
}

function isPrivateAddress(address: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
  if (mapped) return privateRanges.check(mapped, 'ipv4')
  return privateRanges.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
}

/** The addresses of the host; throws when any of them is on a private network */
async function publicAddresses(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await lookup(host, { all: true })
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`${host} resolves to a private network address`)
  }
  return addresses
}

// An early, readable refusal. It is not enough alone: a fetch resolves the host again, so DNS rebinding can answer
// differently the second time. Requests to a merchant's URL go through `publicFetch`, which connects to what was checked.
export async function assertPublicHost(url: URL) {
  await publicAddresses(url)
}

const BODYLESS = new Set([101, 204, 205, 304])
const MAX_BODY_BYTES = 64 * 1024

/**
 * `fetch` for a URL a merchant typed in, in multi-tenant mode: resolves the host once, refuses private addresses and
 * connects to the address it checked (the Host header and TLS name stay those of the URL). Never follows redirects.
 * Answers with at most the first 64 KB of the body.
 */
export async function publicFetch(
  input: URL | string,
  init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {},
): Promise<Response> {
  const url = new URL(input)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`${url.protocol} is not supported`)
  const pinned = (await publicAddresses(url))[0]
  if (!pinned) throw new Error(`${url.hostname} did not resolve`)
  return new Promise<Response>((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: init.method ?? 'GET',
        headers: init.headers,
        signal: init.signal,
        // The one address that was checked; `all` is what newer Node asks for
        lookup: (_host, options, callback) => {
          const answer = { address: pinned.address, family: pinned.family }
          if ((options as { all?: boolean }).all) (callback as (e: null, a: unknown) => void)(null, [answer])
          else callback(null, answer.address, answer.family)
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          if (size >= MAX_BODY_BYTES) return
          chunks.push(chunk)
          size += chunk.length
        })
        res.on('error', reject)
        res.on('end', () => {
          const headers = new Headers()
          for (const [k, v] of Object.entries(res.headers)) {
            for (const value of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, value)
          }
          const status = res.statusCode ?? 0
          resolve(
            new Response(BODYLESS.has(status) ? null : Buffer.concat(chunks).subarray(0, MAX_BODY_BYTES), {
              status,
              statusText: res.statusMessage,
              headers,
            }),
          )
        })
      },
    )
    request.on('error', reject)
    request.end(init.body)
  })
}

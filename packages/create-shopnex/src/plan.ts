import { join } from 'node:path'
import type { Extra } from './extras'

export type ProcessPlan = {
  name: string
  cwd: string
  command: string
  args: string[]
  env: Record<string, string>
  /** Answers (status below 500) once the process is ready */
  readyUrl: string
  /** An app next to the shop: if it fails to start or stops, the rest keeps running */
  optional?: boolean
}

export type Plan = {
  appUrl: string
  storefrontUrl: string
  processes: ProcessPlan[]
}

/** What the admin shows as its version: a release as its tag (v1.2.3), an edge build as edge-<sha> */
export function appVersion(version: string): string {
  const edge = /^0\.0\.0-edge\.(.+)$/.exec(version)
  if (edge) return `edge-${edge[1]}`
  return /^\d+\.\d+\.\d+$/.test(version) ? `v${version}` : version
}

/**
 * The two processes to start from the packaged build (see bundle.ts): the bundled admin and the built storefront, in
 * production mode and on this machine only (HOST=127.0.0.1: a fresh install lets whoever reaches it create the owner).
 */
export function planFromBundle(input: {
  root: string
  shopDir: string
  databaseUrl: string
  port: number
  storefrontPort: number
  secret: string
  env: Record<string, string>
  extras: Extra[]
  /** The private key of each optional app, by name (see app-keys.ts) */
  appKeys?: Record<string, string>
  /** The version the bundle was built as (its manifest.json); unknown on a dry run, before anything is downloaded */
  version?: string
}): Plan {
  const { root, shopDir, databaseUrl, port, storefrontPort, secret, env, extras, appKeys = {}, version } = input
  const extraUrl = (extra: Extra) => `http://localhost:${extra.port}`
  const appUrl = `http://localhost:${port}`
  return {
    appUrl,
    storefrontUrl: `http://localhost:${storefrontPort}`,
    processes: [
      {
        name: 'admin',
        cwd: join(root, 'admin'),
        command: process.execPath,
        args: ['server.mjs'],
        env: {
          // The shop's .env first: what the CLI decides (address, ports, the build's files) wins over it
          ...env,
          NODE_ENV: 'production',
          HOST: '127.0.0.1',
          PORT: String(port),
          DATABASE_URL: databaseUrl,
          SHOPNEX_MIGRATIONS_DIR: join(root, 'migrations'),
          // PostgreSQL from the shop's .env is migrated at start, like the embedded database
          SHOPNEX_AUTO_MIGRATE: 'true',
          SHOPNEX_SECRET: secret,
          // Shown in the account menu. A trial install is updated by running create-shopnex again, so it never asks
          // GitHub for a newer release (the badge would offer steps that do not apply here)
          ...(version && { APP_VERSION: appVersion(version), SHOPNEX_UPDATE_CHECK: 'false' }),
          BETTER_AUTH_URL: appUrl,
          APP_URL: appUrl,
          // Where the admin finds the storefront (Themes, the theme editor) until a Storefront URL is saved in Settings
          STOREFRONT_URL: `http://localhost:${storefrontPort}`,
          // The admin registers an optional app when its address is set (the same variable the app reads)
          ...Object.fromEntries(extras.map((extra) => [extra.urlEnv, extraUrl(extra)])),
        },
        readyUrl: `http://127.0.0.1:${port}/api/v1/health`,
      },
      {
        name: 'storefront',
        cwd: join(root, 'storefront'),
        command: process.execPath,
        args: ['dist/server/entry.mjs'],
        env: {
          NODE_ENV: 'production',
          HOST: '127.0.0.1',
          PORT: String(storefrontPort),
          COMMERCE_PROVIDER: 'shopnex',
          SHOPNEX_URL: appUrl,
          SHOPNEX_PUBLIC_URL: appUrl,
        },
        readyUrl: `http://127.0.0.1:${storefrontPort}/`,
      },
      ...extras.map((extra): ProcessPlan => ({
        name: extra.name,
        cwd: join(root, 'apps', extra.dir),
        command: process.execPath,
        args: ['server.mjs'],
        env: {
          NODE_ENV: 'production',
          HOST: '127.0.0.1',
          PORT: String(extra.port),
          [extra.urlEnv]: extraUrl(extra),
          SHOPNEX_INTERNAL_URL: appUrl,
          // Its identity, kept with the shop so the same shop stays connected
          [extra.keyEnv]: appKeys[extra.name] ?? '',
          // Tables of its own: a schema in the shop's PostgreSQL, or its own embedded database
          ...(extra.database && {
            APP_DATABASE_URL: databaseUrl.startsWith('pglite:')
              ? `pglite:${join(shopDir, 'apps', extra.dir, '.pglite')}`
              : databaseUrl,
          }),
        },
        readyUrl: `http://127.0.0.1:${extra.port}/shopnex/app.js`,
        optional: true,
      })),
    ],
  }
}

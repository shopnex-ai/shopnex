#!/usr/bin/env node
// Builds the packaged ShopNex that `npx create-shopnex` downloads and runs without a checkout:
//
//   pnpm build && pnpm --dir templates/storefront build
//   node scripts/build-node-bundle.mjs 0.14.0 [outDir] [name]   → <outDir>/shopnex-v0.14.0-node.tgz (+ .sha256)
//
// `name` replaces the file's base name (shopnex-v<version>-node), for the rolling edge build: shopnex-edge-node.
//
// Contents: admin/ (the admin, API and checkout server, bundled into a few files; the embedded database is the one
// package left as a real dependency, because it loads its WebAssembly from next to itself; sharp, native code, is left
// out: image resizing is off in this build and the originals are served), storefront/ (the built
// Astro server and the themes), apps/ (the optional Stripe, CJ Dropshipping, Shippo and Reviews servers, one file each), migrations/ and manifest.json. Plain JavaScript and WebAssembly, so one file for
// every OS and CPU. The file layout is what packages/create-shopnex/src/plan.ts (planFromBundle) runs, and what
// packages/cli (shopnex migrate-db) finds admin/migrate-db.mjs in.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const version = process.argv[2]?.replace(/^v/, '')
if (!version) {
  console.error('Usage: node scripts/build-node-bundle.mjs <version> [outDir]')
  process.exit(1)
}
const outDir = resolve(process.argv[3] ?? join(tmpdir(), 'shopnex-bundle'))
const stage = join(outDir, 'stage')

for (const required of [
  'apps/admin-ui/dist/client',
  'apps/admin-ui/dist/server',
  'templates/storefront/dist/server',
  'templates/storefront/built/preview.js',
]) {
  if (!existsSync(join(root, required))) {
    console.error(`${required} is missing. Build first: pnpm build && pnpm --dir templates/storefront build`)
    process.exit(1)
  }
}

rmSync(outDir, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })

// Bundled CommonJS dependencies call require()
const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }
const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  splitting: true,
  minify: true,
  legalComments: 'none',
  outExtension: { '.js': '.mjs' },
  banner,
  logLevel: 'warning',
}

// Admin: the production server (apps/admin-ui/server.mjs) with the TanStack Start build inlined. Static files are
// served from ./dist/client, so the server runs from this folder.
await build({
  ...common,
  entryPoints: [join(root, 'apps/admin-ui/server.mjs')],
  outdir: join(stage, 'admin'),
  external: ['@electric-sql/pglite', 'pg-native', 'sharp'],
})
cpSync(join(root, 'apps/admin-ui/dist/client'), join(stage, 'admin/dist/client'), { recursive: true })
// `shopnex migrate-db` (packages/cli) runs this to move the embedded database to PostgreSQL. It sits beside the schema
// and the migrations it matches, and is one file of its own (no shared chunks with the server)
await build({
  ...common,
  splitting: false,
  entryPoints: [join(root, 'modules/db/src/migrate-db.ts')],
  outdir: join(stage, 'admin'),
  external: ['@electric-sql/pglite', 'pg-native', 'sharp'],
})
// The package's root folder: its package.json is not an export, so walk up from the entry file
let pglite = dirname(createRequire(join(root, 'modules/db/package.json')).resolve('@electric-sql/pglite'))
while (
  !existsSync(join(pglite, 'package.json')) ||
  JSON.parse(readFileSync(join(pglite, 'package.json'), 'utf8')).name !== '@electric-sql/pglite'
) {
  pglite = dirname(pglite)
}
cpSync(pglite, join(stage, 'admin/node_modules/@electric-sql/pglite'), { recursive: true, dereference: true })
// The optional apps keep their data in the embedded database too (when no Postgres is set): one copy they share,
// with the Drizzle driver for it (their bundles leave both out)
cpSync(pglite, join(stage, 'node_modules/@electric-sql/pglite'), { recursive: true, dereference: true })
cpSync(join(root, 'packages/app/node_modules/drizzle-orm'), join(stage, 'node_modules/drizzle-orm'), {
  recursive: true,
  dereference: true,
})

// Storefront: Astro's standalone server, inlined. It reads themes/ from the folder it runs in.
await build({
  ...common,
  entryPoints: [join(root, 'templates/storefront/dist/server/entry.mjs')],
  outdir: join(stage, 'storefront/dist/server'),
})
cpSync(join(root, 'templates/storefront/dist/client'), join(stage, 'storefront/dist/client'), { recursive: true })
cpSync(join(root, 'templates/storefront/themes'), join(stage, 'storefront/themes'), { recursive: true })
// The theme editor's preview connector, read from built/ at request time
cpSync(join(root, 'templates/storefront/built'), join(stage, 'storefront/built'), { recursive: true })

// Optional apps (create-shopnex --with): each one is a single file, bundled the way its Docker image is
for (const app of ['stripe', 'cj-dropshipping', 'shippo', 'reviews', 'paypal']) {
  const bundled = spawnSync(process.execPath, [join(root, 'scripts/bundle-app.mjs'), join(root, 'apps', app)], {
    stdio: 'inherit',
  })
  if (bundled.status !== 0) process.exit(bundled.status ?? 1)
  mkdirSync(join(stage, 'apps', app), { recursive: true })
  cpSync(join(root, 'apps', app, 'dist/server.mjs'), join(stage, 'apps', app, 'server.mjs'))
  // Its SQL migrations, read from next to server.mjs
  if (existsSync(join(root, 'apps', app, 'dist/drizzle'))) {
    cpSync(join(root, 'apps', app, 'dist/drizzle'), join(stage, 'apps', app, 'drizzle'), { recursive: true })
  }
}

cpSync(join(root, 'modules/db/migrations'), join(stage, 'migrations'), { recursive: true })
writeFileSync(join(stage, 'manifest.json'), JSON.stringify({ version, builtAt: new Date().toISOString() }, null, 2))

const file = join(outDir, `${process.argv[4] ?? `shopnex-v${version}-node`}.tgz`)
const tar = spawnSync('tar', ['-czf', file, '-C', stage, '.'], { stdio: 'inherit' })
if (tar.status !== 0) process.exit(tar.status ?? 1)
const sha = createHash('sha256').update(readFileSync(file)).digest('hex')
writeFileSync(`${file}.sha256`, `${sha}  ${file.split('/').pop()}\n`)
rmSync(stage, { recursive: true, force: true })
console.log(`${file}\n${sha}`)

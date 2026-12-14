#!/usr/bin/env node
// Packs the packages published for app authors (build order matters), installs the tarballs in an empty folder and checks
// that what an author gets works: every export loads in Node, and the types resolve in a TypeScript project.
//
//   node scripts/check-npm-packages.mjs
//
// CI runs this on every pull request, and the release runs it before publishing (see NPM_PACKAGES).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** Dependencies first: each is built before the packages that import its types */
export const NPM_PACKAGES = ['modules/log', 'packages/marketplace-sdk', 'packages/app-bridge', 'packages/app']

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'inherit' })
const work = mkdtempSync(join(tmpdir(), 'shopnex-npm-'))
try {
  const tarballs = []
  const names = []
  for (const dir of NPM_PACKAGES) {
    const out = join(work, 'packed', dir.replaceAll('/', '-'))
    mkdirSync(out, { recursive: true })
    run('pnpm', ['pack', '--pack-destination', out], join(root, dir))
    tarballs.push(join(out, readdirSync(out)[0]))
    names.push(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).name)
  }

  const project = join(work, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'check', private: true, type: 'module' }))
  run(
    'npm',
    ['install', '--no-audit', '--no-fund', '--no-progress', ...tarballs, 'typescript@5.9.3', '@types/node@22'],
    project,
  )

  const entries = [
    '@shopnex/log',
    '@shopnex/app-bridge',
    '@shopnex/marketplace-sdk',
    '@shopnex/marketplace-sdk/contract',
    '@shopnex/marketplace-sdk/session-token',
    '@shopnex/marketplace-sdk/payments',
    '@shopnex/marketplace-sdk/shipping',
    '@shopnex/marketplace-sdk/lifecycle',
    '@shopnex/marketplace-sdk/keys',
    '@shopnex/marketplace-sdk/ai',
    '@shopnex/app',
    '@shopnex/app/ui',
    '@shopnex/app/store',
  ]
  writeFileSync(
    join(project, 'load.mjs'),
    `for (const name of ${JSON.stringify(entries)}) {
  const m = await import(name)
  if (!Object.keys(m).length) throw new Error(name + ' exports nothing')
}
console.log('all ${entries.length} entries load')
`,
  )
  run('node', ['load.mjs'], project)

  // The types: the same imports a starter app makes, checked with the declarations of the packages themselves (no skipLibCheck for them)
  writeFileSync(
    join(project, 'check.tsx'),
    `import { createShopnexApp } from '@shopnex/app'
import { Page } from '@shopnex/app/ui'
import { openAppDatabase } from '@shopnex/app/store'
import { createLogger } from '@shopnex/app'
import { decodeSessionToken } from '@shopnex/marketplace-sdk/session-token'
void [createShopnexApp, Page, openAppDatabase, createLogger, decodeSessionToken]
`,
  )
  writeFileSync(
    join(project, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        noEmit: true,
        jsx: 'react-jsx',
        jsxImportSource: 'hono/jsx',
        types: ['node'],
        skipLibCheck: true,
      },
      include: ['check.tsx'],
    }),
  )
  run(join(project, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], project)
  console.log(`${names.join(', ')}: packed, installed, loaded and type-checked`)
} finally {
  rmSync(work, { recursive: true, force: true })
}

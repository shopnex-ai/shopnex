#!/usr/bin/env node
// Builds one of the packages that apps are written against into dist/, for npm:
//
//   node scripts/build-npm-package.mjs packages/app
//
// In the repository these packages export their TypeScript sources (nothing to build). Published, each export points at
// compiled JavaScript and .d.ts files: that is the package.json `publishConfig.exports`, which `pnpm pack` swaps in (it
// also turns `workspace:` and `catalog:` into real versions). Run as `prepack`, so packing builds first.
//
// JavaScript: esbuild, one file per export (shared code goes into chunks), every dependency left as an import.
// Types: tsc, with the workspace packages this one imports mapped to the .d.ts they were built to, so build them first
// (modules/log, then packages/marketplace-sdk, then packages/app).
// @shopnex/app reads two files next to its own source, the browser script (client.ts) and ui.css; both are compiled
// into the bundle, the same way scripts/bundle-app.mjs does it for a deployed app.
import { build, transformSync } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = resolve(process.argv[2] ?? '')
if (!existsSync(join(dir, 'package.json'))) {
  console.error('Usage: node scripts/build-npm-package.mjs <package folder>')
  process.exit(1)
}
const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const src = join(dir, 'src')

// export key → source file, for the exports that are TypeScript (a package that ships its own .js and .d.ts has nothing to build)
const exportsOf = (p) =>
  Object.entries(p.exports ?? {}).flatMap(([key, file]) =>
    typeof file === 'string' && /\.tsx?$/.test(file) ? [[key, file]] : [],
  )
const entries = exportsOf(pkg)
if (!entries.length) {
  console.error(`${pkg.name} exports no TypeScript: nothing to build`)
  process.exit(1)
}
const stem = (file) => basename(file).replace(/\.tsx?$/, '')

// What @shopnex/app reads from disk at runtime, as the exact expression and the text that replaces it
const inlined = {
  'index.ts': [
    {
      read: "toBrowserJs(readFileSync(new URL('./client.ts', import.meta.url), 'utf8'))",
      text: () =>
        transformSync(readFileSync(join(src, 'client.ts'), 'utf8'), { loader: 'ts', target: 'es2022', minify: true })
          .code,
    },
  ],
  'ui.tsx': [
    {
      read: "readFileSync(new URL('./ui.css', import.meta.url), 'utf8')",
      text: () => transformSync(readFileSync(join(src, 'ui.css'), 'utf8'), { loader: 'css', minify: true }).code,
    },
  ],
}
const inlineBrowserFiles = {
  name: 'inline-browser-files',
  setup(b) {
    b.onLoad({ filter: /\.(ts|tsx)$/ }, (args) => {
      const list = pkg.name === '@shopnex/app' && dirname(args.path) === src ? inlined[basename(args.path)] : undefined
      if (!list) return undefined
      let source = readFileSync(args.path, 'utf8')
      for (const { read, text } of list) {
        if (!source.includes(read))
          throw new Error(`${read} not found in ${args.path}: update scripts/build-npm-package.mjs`)
        source = source.replace(read, () => JSON.stringify(text()))
      }
      return { contents: source, loader: args.path.endsWith('x') ? 'tsx' : 'ts', resolveDir: dirname(args.path) }
    })
  },
}

rmSync(join(dir, 'dist'), { recursive: true, force: true })

await build({
  entryPoints: entries.map(([, file]) => join(dir, file)),
  outdir: join(dir, 'dist'),
  outbase: src,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  packages: 'external',
  jsx: 'automatic',
  jsxImportSource: 'hono/jsx',
  legalComments: 'none',
  plugins: [inlineBrowserFiles],
})

// The .d.ts files of the workspace packages this one imports: <their folder>/dist/<export>.d.ts, built before this one
const workspaceDirs = ['modules', 'packages'].flatMap((top) =>
  readdirSync(join(root, top)).map((name) => join(root, top, name)),
)
const paths = {}
for (const [name, range] of Object.entries(pkg.dependencies ?? {})) {
  if (!String(range).startsWith('workspace:')) continue
  const depDir = workspaceDirs.find(
    (d) =>
      existsSync(join(d, 'package.json')) && JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).name === name,
  )
  if (!depDir) throw new Error(`${name} is not in the workspace`)
  for (const [key, file] of exportsOf(JSON.parse(readFileSync(join(depDir, 'package.json'), 'utf8')))) {
    const types = join(depDir, 'dist', `${stem(file)}.d.ts`)
    if (!existsSync(types)) throw new Error(`${types} is missing: build ${name} before ${pkg.name}`)
    paths[name + key.slice(1)] = [types]
  }
}

const tsconfig = join(dir, 'tsconfig.build.json')
writeFileSync(
  tsconfig,
  JSON.stringify({
    extends: './tsconfig.json',
    compilerOptions: {
      noEmit: false,
      declaration: true,
      emitDeclarationOnly: true,
      outDir: 'dist',
      rootDir: 'src',
      paths,
    },
    files: entries.map(([, file]) => file),
    include: [],
  }),
)
try {
  execFileSync(join(root, 'node_modules/.bin/tsc'), ['-p', tsconfig], { stdio: 'inherit' })
} finally {
  rmSync(tsconfig, { force: true })
}
console.log(
  `${pkg.name}: built ${entries.length} export${entries.length > 1 ? 's' : ''} into ${relative(root, join(dir, 'dist'))}`,
)

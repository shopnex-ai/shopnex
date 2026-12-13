// The Docker image keeps uploads on the /data volume: deploy/start.sh defaults FILES_DIR there (issue #590). Runs the
// line from the script itself with bash, so changing or dropping it fails here.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const line = readFileSync(new URL('../../../deploy/start.sh', import.meta.url), 'utf8')
  .split('\n')
  .find((l) => l.startsWith('export FILES_DIR='))

const filesDir = (env: Record<string, string>) =>
  execFileSync('bash', ['-c', `${line}; printf %s "$FILES_DIR"`], { env, encoding: 'utf8' })

test('start.sh sets FILES_DIR', () => {
  assert.ok(line)
})

test('defaults to /data/files, on the volume', () => {
  assert.equal(filesDir({}), '/data/files')
})

test('follows DATA_DIR', () => {
  assert.equal(filesDir({ DATA_DIR: '/mnt/shop' }), '/mnt/shop/files')
})

test('an explicit FILES_DIR wins', () => {
  assert.equal(filesDir({ FILES_DIR: '/custom', DATA_DIR: '/mnt/shop' }), '/custom')
})

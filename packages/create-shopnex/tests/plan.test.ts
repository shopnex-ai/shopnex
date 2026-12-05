import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appVersion, planFromBundle } from '../src/plan'

test('the packaged build runs in production mode, on this machine only, with its own secret and migrations', () => {
  const plan = planFromBundle({
    root: '/app/0.14.0',
    shopDir: '/data',
    databaseUrl: 'pglite:/data/shop',
    env: { SMTP_HOST: 'mail.example.com', PORT: '1' },
    extras: [],
    port: 3100,
    storefrontPort: 4400,
    secret: 's3cret',
  })
  const [admin, storefront] = plan.processes
  assert.ok(admin && storefront)
  assert.deepEqual([admin.cwd, admin.args], ['/app/0.14.0/admin', ['server.mjs']])
  assert.equal(admin.command, process.execPath)
  assert.equal(admin.env.NODE_ENV, 'production')
  assert.equal(admin.env.HOST, '127.0.0.1', 'a fresh install lets whoever reaches it create the owner')
  assert.equal(admin.env.PORT, '3100', 'the flags win over the .env')
  assert.equal(admin.env.SMTP_HOST, 'mail.example.com', 'the rest of the .env reaches the admin')
  assert.equal(storefront.env.SMTP_HOST, undefined, 'and only the admin')
  assert.equal(admin.env.DATABASE_URL, 'pglite:/data/shop')
  assert.equal(admin.env.SHOPNEX_MIGRATIONS_DIR, '/app/0.14.0/migrations')
  assert.equal(admin.env.SHOPNEX_AUTO_MIGRATE, 'true')
  assert.equal(admin.env.SHOPNEX_SECRET, 's3cret')
  assert.equal(admin.env.STOREFRONT_URL, 'http://localhost:4400', 'Themes and the theme editor need the storefront')
  assert.deepEqual([storefront.cwd, storefront.args], ['/app/0.14.0/storefront', ['dist/server/entry.mjs']])
  assert.equal(storefront.env.HOST, '127.0.0.1')
  assert.equal(storefront.env.PORT, '4400')
  assert.equal(storefront.env.SHOPNEX_URL, 'http://localhost:3100')
})

test('the admin is told which version it is, and a trial install does not look for releases', () => {
  const input = {
    root: '/app/0.14.0',
    shopDir: '/data',
    databaseUrl: 'pglite:/data/shop',
    env: {},
    extras: [],
    port: 3100,
    storefrontPort: 4400,
    secret: 's3cret',
  }
  const [admin] = planFromBundle({ ...input, version: '0.14.0' }).processes
  assert.equal(admin?.env.APP_VERSION, 'v0.14.0', 'the same form as the Docker image')
  assert.equal(admin?.env.SHOPNEX_UPDATE_CHECK, 'false')
  const [dry] = planFromBundle(input).processes
  assert.equal(dry?.env.APP_VERSION, undefined, 'a dry run has no build on disk to ask')
})

test('a release is shown as its tag and an edge build as edge-<sha>, like the Docker images', () => {
  assert.equal(appVersion('1.2.3'), 'v1.2.3')
  assert.equal(appVersion('0.0.0-edge.abc1234'), 'edge-abc1234')
  assert.equal(appVersion('1.2.3-rc.1'), '1.2.3-rc.1')
})

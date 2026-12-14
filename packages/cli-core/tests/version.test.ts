import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appVersion } from '../src/version'

test('a release is shown as its tag and an edge build as edge-<sha>, like the Docker images and the admin', () => {
  assert.equal(appVersion('1.2.3'), 'v1.2.3')
  assert.equal(appVersion('0.0.0-edge.abc1234'), 'edge-abc1234')
  assert.equal(appVersion('1.2.3-rc.1'), '1.2.3-rc.1')
})

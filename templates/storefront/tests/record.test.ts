// The demo's session replay of the theme editor's preview: only PostHog's own hosts, every input masked, nothing kept.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'

interface FakeScript {
  src?: string
  onload?: () => void
}
let appended: FakeScript[] = []
let inits: { key: string; config: Record<string, unknown> }[] = []
const w: Record<string, unknown> = {}
Object.assign(globalThis, {
  window: w,
  document: {
    createElement: () => ({}) as FakeScript,
    head: { append: (script: FakeScript) => appended.push(script) },
  },
})
const { joinRecording } = await import('../src/runtime/record')

beforeEach(() => {
  appended = []
  inits = []
  delete w.shopnexRecording
  w.posthog = { init: (key: string, config: Record<string, unknown>) => inits.push({ key, config }) }
})

describe('joinRecording', () => {
  test('loads PostHog from its assets host and records with inputs masked, keeping nothing', () => {
    joinRecording({ key: 'phc_demo', host: 'https://eu.i.posthog.com' })
    assert.equal(appended.length, 1)
    assert.equal(appended[0]!.src, 'https://eu-assets.i.posthog.com/static/array.js')
    appended[0]!.onload?.()
    assert.equal(inits.length, 1)
    assert.equal(inits[0]!.key, 'phc_demo')
    assert.deepEqual(inits[0]!.config, {
      api_host: 'https://eu.i.posthog.com',
      persistence: 'memory',
      autocapture: false,
      capture_pageview: false,
      disable_session_recording: false,
      session_recording: { maskAllInputs: true, recordCrossOriginIframes: true },
    })
  })

  test('only once per page', () => {
    joinRecording({ key: 'k', host: 'https://eu.i.posthog.com' })
    joinRecording({ key: 'k', host: 'https://eu.i.posthog.com' })
    assert.equal(appended.length, 1)
  })

  test('never loads a script from anywhere but PostHog', () => {
    for (const host of [
      'https://evil.example',
      'https://eu.i.posthog.com.evil.example',
      'http://eu.i.posthog.com',
      'nonsense',
    ])
      joinRecording({ key: 'k', host })
    assert.equal(appended.length, 0)
  })
})

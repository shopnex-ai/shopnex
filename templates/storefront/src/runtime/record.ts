// Session replay of the theme editor's preview, only on a ShopNex whose admin is itself being recorded (the public
// demo): the admin sends its analytics key over the editor's channel (src/runtime/preview.ts), and this joins its
// recording. A cross-origin iframe's content is invisible to the admin's recording unless the page in it takes part
// (PostHog's recordCrossOriginIframes, on both sides). Nothing else is captured here and nothing is stored: no
// pageviews, no autocapture, no persistence, every input masked.
interface Posthog {
  init(key: string, config: Record<string, unknown>): void
}

export function joinRecording({ key, host }: { key: string; host: string }) {
  const w = window as { posthog?: Posthog; shopnexRecording?: boolean }
  if (w.shopnexRecording) return
  let apiHost: string
  try {
    apiHost = new URL(host).origin
  } catch {
    return
  }
  // PostHog's own hosts only: the key and host come from the admin, but the script is never loaded from anywhere else
  if (!/^https:\/\/([a-z]+\.)?i\.posthog\.com$/.test(apiHost)) return
  w.shopnexRecording = true
  const script = document.createElement('script')
  script.async = true
  script.crossOrigin = 'anonymous'
  script.src = `${apiHost.replace('.i.posthog.com', '-assets.i.posthog.com')}/static/array.js`
  script.onload = () =>
    w.posthog?.init(key, {
      api_host: apiHost,
      persistence: 'memory',
      autocapture: false,
      capture_pageview: false,
      disable_session_recording: false,
      session_recording: { maskAllInputs: true, recordCrossOriginIframes: true },
    })
  document.head.append(script)
}

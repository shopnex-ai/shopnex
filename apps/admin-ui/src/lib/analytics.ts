// PostHog for hosted deployments of ShopNex (demo.shopnex.ai, the public demo). It exists only when the operator sets
// POSTHOG_KEY at runtime: a clone, a fork or a self-hosted install has no key anywhere, so nothing loads and nothing
// is sent. The key is never in the source or the image: it is read from the server's environment and handed to the
// browser by the root loader.
//
// The admin shows customer names, emails and orders, so this is deliberately narrow: pageviews plus autocapture of
// opted-in elements only (mark an element with data-ph-capture; everything else is ignored because autocapture records
// element text), no person profiles, and no session replay, except on the public demo (DEMO_MODE=true), where the data
// is fake and replay shows where visitors get stuck. Even there every input is masked, so nothing typed is recorded.
// On the demo the theme editor's preview (the storefront, another origin, in an iframe) is recorded too: the admin
// hands the key to the preview over the editor's channel (see the `record` message in @shopnex/storefront-sdk), and
// only when replay is on, so a real shop's storefront never receives it.

export interface AnalyticsConfig {
  key: string
  host: string
  /** Session replay: the public demo only. Never true for a real shop. */
  replay?: boolean
}

// The official PostHog loader stub: queues calls until the library arrives from the CDN.
const LOADER =
  '!function(t,e){var o,n,p,r;e.__SV||(window.posthog&&window.posthog.__loaded)||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init capture register register_once register_for_session unregister unregister_for_session getFeatureFlag getFeatureFlagPayload isFeatureEnabled reloadFeatureFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException loadToolbar get_property getSessionProperty createPersonProfile opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing clear_opt_in_out_capturing debug".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);'

export function analyticsScript({ key, host, replay = false }: AnalyticsConfig) {
  return `${LOADER}
posthog.init(${JSON.stringify(key)}, {
  api_host: ${JSON.stringify(host)},
  defaults: 'latest',
  person_profiles: 'identified_only',
  persistence: 'localStorage',
  respect_dnt: false,
  autocapture: {
    css_selector_allowlist: ['[data-ph-capture]'],
    capture_copied_text: false,
  },
  mask_all_element_attributes: true,
  disable_session_recording: ${replay ? 'false' : 'true'},${replay ? '\n  session_recording: { maskAllInputs: true, recordCrossOriginIframes: true },' : ''}
  capture_pageview: 'history_change',
});
posthog.register({ site: 'app' });${replay ? `\nwindow.shopnexReplay = ${JSON.stringify({ key, host })};` : ''}`
}

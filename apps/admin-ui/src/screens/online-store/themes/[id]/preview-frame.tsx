// The real storefront in an iframe, showing the draft (preview token in the URL). After each save the
// editor bumps `reloadKey`; the theme's preview script (`connectThemePreview` from
// @shopnex/storefront-sdk/theme-preview) reloads in place and keeps its scroll position. A theme that never says "ready" isn't reading the draft: we
// reload the whole iframe instead and tell the merchant why their changes might not show.
import { useEffect, useRef, useState } from 'react'
import {
  THEME_EDITOR_SOURCE,
  THEME_PREVIEW_PARAM,
  isThemePreviewMessage,
  type ThemeEditorMessage,
} from '@shopnex/storefront-sdk/theme-preview'
import { client } from '@/lib/orpc'
import { cn } from '@/lib/utils'
import { PreviewLoader } from '../preview-loader'

// Tokens last an hour; renew well before that
const TOKEN_REFRESH_MS = 45 * 60 * 1000
const READY_TIMEOUT_MS = 8000

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

const selectMessage = (sectionId: string, blockId: string | null) => ({
  type: 'select' as const,
  sectionId,
  ...(blockId && { blockId }),
})

type Props = {
  storefrontUrl: string
  /** The library copy to preview (its draft) */
  copyId: string
  reloadKey: number
  selectedSectionId: string | null
  /** The block picked inside that section, if any: the preview outlines it instead of the section */
  selectedBlockId?: string | null
  /** The merchant clicked a section (or a block of it) in the preview */
  onPick?: (sectionId: string, blockId?: string) => void
  /** Which page of the storefront to show, e.g. "/collections/all" */
  path?: string
  device: 'desktop' | 'mobile'
}

export function PreviewFrame({
  storefrontUrl,
  copyId,
  reloadKey,
  selectedSectionId,
  selectedBlockId = null,
  onPick,
  path = '/',
  device,
}: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const origin = new URL(storefrontUrl).origin
  const [token, setToken] = useState<string | null>(null)
  const [hardReloads, setHardReloads] = useState(0)
  const [ready, setReady] = useState(false)
  const [noBridge, setNoBridge] = useState(false)
  const selected = useRef(selectedSectionId)
  selected.current = selectedSectionId
  const selectedBlock = useRef(selectedBlockId)
  selectedBlock.current = selectedBlockId
  const picked = useRef(onPick)
  picked.current = onPick

  const post = (message: DistributiveOmit<ThemeEditorMessage, 'source'>) =>
    frame.current?.contentWindow?.postMessage({ source: THEME_EDITOR_SOURCE, ...message }, origin)

  useEffect(() => {
    let cancelled = false
    const renew = () => client.admin.themes.previewToken({ id: copyId }).then((t) => !cancelled && setToken(t.token))
    renew()
    const timer = setInterval(renew, TOKEN_REFRESH_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [copyId])

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return
      if (!isThemePreviewMessage(event.data)) return
      if (event.data.type === 'select') {
        picked.current?.(event.data.sectionId, event.data.blockId)
        return
      }
      setReady(true)
      setNoBridge(false)
      // The demo's session replay (lib/analytics.ts) records the preview too, if the page in it takes part
      const replay = (window as { shopnexReplay?: { key: string; host: string } }).shopnexReplay
      if (replay) post({ type: 'record', key: replay.key, host: replay.host })
      if (selected.current) post(selectMessage(selected.current, selectedBlock.current))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `post` only reads refs
  }, [origin])

  // A new src (token renewed) or a hard reload loads a fresh page, which has to say "ready" again
  useEffect(() => setReady(false), [token, hardReloads, path])
  useEffect(() => {
    if (!token || ready) return
    const timer = setTimeout(() => setNoBridge(true), READY_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [token, ready, hardReloads, path])

  useEffect(() => {
    if (reloadKey === 0) return
    if (ready) post({ type: 'reload' })
    else setHardReloads((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on a new save
  }, [reloadKey])

  useEffect(() => {
    if (ready && selectedSectionId) post(selectMessage(selectedSectionId, selectedBlockId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSectionId, selectedBlockId, ready])

  const src = token
    ? `${storefrontUrl.replace(/\/$/, '')}${path}?${THEME_PREVIEW_PARAM}=${encodeURIComponent(token)}`
    : null

  return (
    <div className="flex h-full flex-col">
      {noBridge && (
        <p className="border-b bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          The storefront isn&apos;t showing your draft. Check that it is connected to this ShopNex (in the bundled
          template: COMMERCE_PROVIDER=shopnex) and that its theme supports the editor.
        </p>
      )}
      <div className="flex flex-1 justify-center overflow-hidden bg-muted/40 p-3">
        <div
          className={cn(
            'relative h-full overflow-hidden rounded-md border bg-white shadow-sm transition-[width]',
            device === 'mobile' ? 'w-[390px] max-w-full' : 'w-full',
          )}
        >
          {src && (
            <iframe
              key={hardReloads}
              ref={frame}
              src={src}
              title="Storefront preview"
              className="h-full w-full border-0 bg-white"
            />
          )}
          {/* Until the storefront says "ready" (or we give up waiting and show the warning above) */}
          {(!src || (!ready && !noBridge)) && <PreviewLoader />}
        </div>
      </div>
    </div>
  )
}

import { Workspace } from '@/components/admin/workspace'
import { PreviewLoader } from '@/screens/online-store/themes/preview-loader'

// The ShopNex logo, centered where an app will appear. Shown while the app page loads and again while the app's own
// page loads inside the frame: both use this, so the logo is in the same place for both.
// `children` (the frame, the header) go in the same box, under the loader.
export function AppLoading({
  loading = true,
  header,
  children,
}: {
  loading?: boolean
  header?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <Workspace>
      {header}
      <div className="relative flex-1">
        {children}
        {loading && <PreviewLoader />}
      </div>
    </Workspace>
  )
}

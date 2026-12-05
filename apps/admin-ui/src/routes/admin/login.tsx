import { createFileRoute } from '@tanstack/react-router'
import { ShopnexBrand } from '@/components/admin/shopnex-logo'
import { getDemoLogin, getSocialProviders } from '@/lib/session.functions'
import { adminContextQuery } from '@/lib/admin-context'
import { LoginForm } from '@/screens/auth/login-form'

export const Route = createFileRoute('/admin/login')({
  staticData: { standalone: true },
  validateSearch: (search: Record<string, unknown>): { error?: string; next?: string; demo?: boolean } => ({
    error: typeof search.error === 'string' ? search.error : undefined,
    next: typeof search.next === 'string' ? search.next : undefined,
    // ?demo prefills the shared demo login on a demo deployment (DEMO_MODE=true)
    demo: search.demo === '' || search.demo === true || search.demo === 'true' || search.demo === 1 ? true : undefined,
  }),
  loaderDeps: ({ search }) => ({ demo: search.demo }),
  loader: async ({ deps, context }) => ({
    providers: await getSocialProviders(),
    openSignup: (await context.queryClient.ensureQueryData(adminContextQuery)).openSignup,
    demoLogin: deps.demo ? await getDemoLogin() : null,
  }),
  // A shared demo link (?demo, only set on a DEMO_MODE deployment) gets a link-preview card; a normal install's login page stays plain
  head: ({ loaderData }) => {
    if (!loaderData?.demoLogin) return {}
    const title = 'ShopNex live demo: open-source Shopify alternative'
    const description =
      'Try the ShopNex admin with a shared demo login. Products, orders, checkout and apps, self-hosted and MIT licensed.'
    return {
      meta: [
        { title },
        { name: 'description', content: description },
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: 'ShopNex' },
        { property: 'og:title', content: title },
        { property: 'og:description', content: description },
        { property: 'og:image', content: 'https://shopnex.ai/og.png' },
        { property: 'og:image:width', content: '1200' },
        { property: 'og:image:height', content: '630' },
        { name: 'twitter:card', content: 'summary_large_image' },
      ],
    }
  },
  component: LoginPage,
})

function LoginPage() {
  const search = Route.useSearch()
  const { providers, demoLogin, openSignup } = Route.useLoaderData()
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-md">
        <ShopnexBrand />
        <LoginForm
          providers={providers}
          error={search.error}
          next={search.next}
          defaults={demoLogin}
          openSignup={openSignup}
        />
      </div>
    </div>
  )
}

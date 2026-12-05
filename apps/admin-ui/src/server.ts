import type { Conn } from '@shopnex/db'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { createLogger } from '@shopnex/log'

const log = createLogger('shopnex')

type StartupGlobal = typeof globalThis & {
  shopnexBackgroundServices?: Promise<void>
  shopnexRejectionLogger?: true
}
const startupGlobal = globalThis as StartupGlobal

// A rejected promise nobody awaited (in a worker, a call to an app or an AI provider…) would make Node exit, taking
// checkout down with it: log it instead. Registered once, also across dev reloads.
if (!startupGlobal.shopnexRejectionLogger) {
  startupGlobal.shopnexRejectionLogger = true
  process.on('unhandledRejection', (reason) => log.error({ err: reason }, 'unhandled rejection'))
}

function startBackgroundServices() {
  startupGlobal.shopnexBackgroundServices ??= (async () => {
    // The embedded database (DATABASE_URL=pglite:…) is migrated here, before anything queries it
    const { db, prepareDatabase } = await import('@shopnex/db')
    await prepareDatabase()
    const [
      { startDeliveryWorker },
      { startPaymentsWorker },
      { startAutomationsWorker },
      { setField },
      { startEmailWorker, customTemplateService },
      { assertPublicHost, publicFetch },
      { isMultiTenant },
      { appService, instanceSignature, marketplaceService, serverUrl },
    ] = await Promise.all([
      import('@shopnex/webhooks/worker'),
      import('@shopnex/payments/worker'),
      import('@shopnex/automations/worker'),
      import('@shopnex/api/automation-actions'),
      import('@shopnex/email'),
      import('@shopnex/webhooks/network'),
      import('@shopnex/tenancy'),
      import('@shopnex/apps'),
    ])
    startDeliveryWorker({ allowPrivateNetworks: !isMultiTenant, instanceSignature, resolveUrl: serverUrl }, db)
    startPaymentsWorker(db)
    startAutomationsWorker(
      {
        sendTemplate: customTemplateService.sendTemplate,
        setField,
        // Same rule as webhook endpoints: a merchant-typed URL may not reach the platform's own network in multi-tenant mode
        assertUrl: async (url) => {
          if (isMultiTenant) await assertPublicHost(url)
        },
        // ... and the request connects to the address that was checked, so a DNS answer that changes cannot reach inside
        fetch: isMultiTenant ? publicFetch : fetch,
      },
      db,
    )
    startEmailWorker(db)
    marketplaceService.startMarketplaceSync()
    appService.registerBundledApps()
  })().catch((error) => {
    startupGlobal.shopnexBackgroundServices = undefined
    throw error
  })
  return startupGlobal.shopnexBackgroundServices
}

export default createServerEntry({
  async fetch(request, options) {
    await startBackgroundServices()
    return handler.fetch(request, options)
  },
})

import { defineModule } from '@shopnex/kit'
import './cart.hooks'
import {
  addressSuggestionSettings as addressSuggestionRoutes,
  carrierServices as carrierServiceRoutes,
  carrierServicesApp as carrierAppRoutes,
  shippingRates as shippingRateRoutes,
} from './cart.router'
import { addressSuggestionSettings, cartLines, carts, carrierServices, shippingRates } from './cart.schema'

// email_deliveries points at carts, so email sits above this
export const cartModule = defineModule({
  name: 'cart',
  dependsOn: [
    'apps',
    'catalog',
    'channels',
    'core',
    'custom-fields',
    'customers',
    'db',
    'marketplace-sdk',
    'orders',
    'payments',
    'pricing',
    'rpc',
  ],
  tables: { addressSuggestionSettings, cartLines, carts, carrierServices, shippingRates },
  router: {
    addressSuggestions: addressSuggestionRoutes,
    shippingRates: shippingRateRoutes,
    carrierServices: carrierServiceRoutes,
    carrierServicesApp: carrierAppRoutes,
  },
})

// What the steps of an automation do in the shop, as the engine asks for it (see Deps in @shopnex/automations). Here, not in the
// automations module: it would have to import customers and orders, which sit above it.
import type { Conn } from '@shopnex/db'
import { CustomFieldError } from '@shopnex/custom-fields'
import { customerService } from '@shopnex/customers'
import { OrderError, orderService } from '@shopnex/orders'
import type { Deps } from '@shopnex/automations'

/**
 * Sets a custom field of a customer or an order. A record that already has the value is left alone: writing it again would emit
 * `customer.updated` or `order.updated` for nothing, and an automation that waits for that event would start itself again.
 */
export const setField: Deps['setField'] = async (shopId, { resource, id, key, value }, conn: Conn) => {
  try {
    if (resource === 'customer') {
      const customer = await customerService.getById(shopId, id, conn)
      if (!customer) return { status: 'missing' }
      if (customer.customFields[key] === value) return { status: 'unchanged' }
      await customerService.update(shopId, id, { customFields: { [key]: value } }, conn)
      return { status: 'set' }
    }
    const order = await orderService.getById(shopId, id, conn)
    if (!order) return { status: 'missing' }
    if (order.customFields[key] === value) return { status: 'unchanged' }
    await orderService.setCustomFields(shopId, id, { [key]: value }, conn)
    return { status: 'set' }
  } catch (error) {
    if (error instanceof CustomFieldError) return { status: 'invalid', message: error.message }
    if (error instanceof OrderError && error.code === 'ORDER_NOT_FOUND') return { status: 'missing' }
    throw error
  }
}

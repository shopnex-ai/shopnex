import { and, count, desc, eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { automationRuns, automations, type Automation } from './automations.schema'
import { AutomationError } from './automations.errors'
import { MAX_AUTOMATIONS_PER_SHOP, type AutomationTrigger, type Condition, type Step } from './steps'

export interface AutomationInput {
  name: string
  trigger: AutomationTrigger
  conditions: Condition[]
  steps: Step[]
  active?: boolean
}

export async function list(shopId: string, conn: Conn) {
  return conn.select().from(automations).where(eq(automations.shopId, shopId)).orderBy(desc(automations.createdAt))
}

export async function get(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(automations)
    .where(and(eq(automations.shopId, shopId), eq(automations.id, id)))
  return row ?? null
}

export async function create(shopId: string, input: AutomationInput, conn: Conn) {
  const [{ total } = { total: 0 }] = await conn
    .select({ total: count() })
    .from(automations)
    .where(eq(automations.shopId, shopId))
  if (total >= MAX_AUTOMATIONS_PER_SHOP) {
    throw new AutomationError('TOO_MANY', `A shop can have ${MAX_AUTOMATIONS_PER_SHOP} automations`)
  }
  const [row] = await conn
    .insert(automations)
    .values({ shopId, ...input, active: input.active ?? false })
    .returning()
  return row!
}

export async function update(shopId: string, id: string, patch: Partial<AutomationInput>, conn: Conn) {
  const [row] = await conn
    .update(automations)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(automations.shopId, shopId), eq(automations.id, id)))
    .returning()
  return row ?? null
}

export async function remove(shopId: string, id: string, conn: Conn): Promise<Automation | null> {
  const [row] = await conn
    .delete(automations)
    .where(and(eq(automations.shopId, shopId), eq(automations.id, id)))
    .returning()
  return row ?? null
}

export async function listRuns(
  shopId: string,
  input: { automationId: string; limit: number; offset: number },
  conn: Conn,
) {
  if (!(await get(shopId, input.automationId, conn))) return null
  const where = and(eq(automationRuns.shopId, shopId), eq(automationRuns.automationId, input.automationId))
  const [items, [totalRow]] = await Promise.all([
    conn
      .select()
      .from(automationRuns)
      .where(where)
      .orderBy(desc(automationRuns.createdAt))
      .limit(input.limit)
      .offset(input.offset),
    conn.select({ total: count() }).from(automationRuns).where(where),
  ])
  return { items, total: totalRow?.total ?? 0 }
}

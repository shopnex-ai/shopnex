// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations.
// Automations (Admin → Automations): when an event happens and its conditions hold, a run starts and goes through the steps.
// A run is also the queue of its waits: it sleeps in this table until `nextRunAt`, so nothing is lost across a restart.
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { shops } from '@shopnex/core/schema'
import type { AutomationTrigger, Condition, Step } from './steps'

// timestamptz: the worker compares these with JS dates, which must not depend on the DB's time zone
export const automations = pgTable(
  'automations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    // Only an active automation starts runs; a new one is a draft
    active: boolean('active').notNull().default(false),
    // The event that starts it (a webhook topic)
    trigger: text('trigger').$type<AutomationTrigger>().notNull(),
    conditions: jsonb('conditions').$type<Condition[]>().notNull().default([]),
    steps: jsonb('steps').$type<Step[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('automations_shop_trigger_idx').on(t.shopId, t.trigger)],
)

export const AUTOMATION_RUN_STATUSES = ['pending', 'succeeded', 'failed', 'cancelled'] as const
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number]

export const automationRuns = pgTable(
  'automation_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    automationId: uuid('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    status: text('status').$type<AutomationRunStatus>().notNull().default('pending'),
    // The event as it was when it happened (a snapshot: a step reads it, not the live order)
    event: jsonb('event').$type<unknown>().notNull(),
    // The step to run next; steps before it are done
    stepIndex: integer('step_index').notNull().default(0),
    // Failed tries of the current step
    attempts: integer('attempts').notNull().default(0),
    // When the worker picks it up next (a wait pushes it forward; also pushed while a step is in flight)
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('automation_runs_due_idx').on(t.status, t.nextRunAt),
    index('automation_runs_automation_idx').on(t.automationId, t.createdAt),
  ],
)

export type Automation = typeof automations.$inferSelect
export type AutomationRun = typeof automationRuns.$inferSelect

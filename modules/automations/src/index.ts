export * as automationService from './automations.service'
export { AutomationError } from './automations.errors'
export { startAutomationsWorker } from './worker'
export { processDue, type Deps, type EmailOutcome } from './engine'
export { getPath, matches, render } from './template'
export {
  AUTOMATION_RUN_STATUSES,
  automationRuns,
  automations,
  type Automation,
  type AutomationRun,
  type AutomationRunStatus,
} from './automations.schema'
export {
  AUTOMATION_TRIGGERS,
  type AutomationTrigger,
  CONDITION_OPERATORS,
  MAX_AUTOMATIONS_PER_SHOP,
  MAX_CONDITIONS,
  MAX_STEPS,
  MAX_WAIT_MINUTES,
  STEP_TYPES,
  type Condition,
  type ConditionOperator,
  type Step,
} from './steps'

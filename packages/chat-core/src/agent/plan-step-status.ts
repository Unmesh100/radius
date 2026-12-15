/**
 * Todo and plan steps arrive with their status spelled several ways:
 * `in_progress`, Codex's `inProgress`, and `TODO_STATUS_*` enum names.
 * Everything that reads a step status maps it through here.
 */
export type PlanStepStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

// A Map so that keys like `constructor` don't resolve to Object.prototype members.
const PLAN_STEP_STATUS_ALIASES: ReadonlyMap<string, PlanStepStatus> = new Map([
  ['pending', 'pending'],
  ['TODO_STATUS_PENDING', 'pending'],
  ['in_progress', 'in_progress'],
  ['inProgress', 'in_progress'],
  ['TODO_STATUS_IN_PROGRESS', 'in_progress'],
  ['completed', 'completed'],
  ['TODO_STATUS_COMPLETED', 'completed'],
  ['cancelled', 'cancelled'],
  ['TODO_STATUS_CANCELLED', 'cancelled'],
])

/** Any other value, including a missing one, is `pending`. */
export function normalizePlanStepStatus(value: unknown): PlanStepStatus {
  return typeof value === 'string'
    ? PLAN_STEP_STATUS_ALIASES.get(value) ?? 'pending'
    : 'pending'
}

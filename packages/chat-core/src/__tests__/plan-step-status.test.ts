import { describe, expect, it } from 'vitest'
import { normalizePlanStepStatus } from '../index'

describe('normalizePlanStepStatus', () => {
  it.each([
    ['pending', 'pending'],
    ['TODO_STATUS_PENDING', 'pending'],
    ['in_progress', 'in_progress'],
    ['inProgress', 'in_progress'],
    ['TODO_STATUS_IN_PROGRESS', 'in_progress'],
    ['completed', 'completed'],
    ['TODO_STATUS_COMPLETED', 'completed'],
    ['cancelled', 'cancelled'],
    ['TODO_STATUS_CANCELLED', 'cancelled'],
  ])('maps %s to %s', (value, expected) => {
    expect(normalizePlanStepStatus(value)).toBe(expected)
  })

  it.each([
    ['an unknown string', 'done'],
    ['a different case', 'Completed'],
    ['an empty string', ''],
    ['an Object.prototype key', 'constructor'],
    ['a number', 1],
    ['null', null],
    ['undefined', undefined],
    ['an object', { status: 'completed' }],
  ])('maps %s to pending', (_label, value) => {
    expect(normalizePlanStepStatus(value)).toBe('pending')
  })
})

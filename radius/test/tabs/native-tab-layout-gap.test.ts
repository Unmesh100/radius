import assert from 'node:assert/strict'
import test from 'node:test'
import { RendererNativeTabLayoutReconciliationService } from '../../src/renderer/features/tabs/runtime/renderer-native-tab-layout-reconciliation-service.ts'

import {
  evaluateNativeTabLayoutEvent,
} from '../../src/renderer/features/tabs/lib/native-tab-layout.ts'
import {
  tabSlotsFromTabIds,
  type TabSlotsState,
} from '../../src/renderer/features/tabs/lib/tab-slots.ts'

function layoutOf(tabIds: readonly number[]): TabSlotsState {
  return tabSlotsFromTabIds(tabIds, tabIds[0] ?? null)
}

test('sequential layout revisions do not report a gap', () => {
  const decision = evaluateNativeTabLayoutEvent({
    currentLayout: layoutOf([1, 2]),
    nextLayout: layoutOf([2, 1]),
    eventRevision: 6,
    acceptedRevision: 5,
  })
  assert.equal(decision.status, 'accepted')
  assert.equal(decision.gapDetected, false)
  assert.equal(decision.nextAcceptedRevision, 6)
})

test('a skipped revision reports a gap while still accepting the event', () => {
  const decision = evaluateNativeTabLayoutEvent({
    currentLayout: layoutOf([1, 2]),
    nextLayout: layoutOf([2, 1]),
    eventRevision: 8,
    acceptedRevision: 5,
  })
  assert.equal(decision.status, 'accepted')
  assert.equal(decision.gapDetected, true)
  assert.equal(decision.nextAcceptedRevision, 8)
})

test('unknown accepted revision (first event) never reports a gap', () => {
  const decision = evaluateNativeTabLayoutEvent({
    currentLayout: layoutOf([1]),
    nextLayout: layoutOf([1, 2]),
    eventRevision: 40,
    acceptedRevision: 0,
  })
  assert.equal(decision.status, 'accepted')
  assert.equal(decision.gapDetected, false)
})

test('stale events keep the accepted high-water and do not resync-loop', () => {
  const decision = evaluateNativeTabLayoutEvent({
    currentLayout: layoutOf([1, 2]),
    nextLayout: layoutOf([2, 1]),
    eventRevision: 3,
    acceptedRevision: 5,
  })
  assert.equal(decision.status, 'stale')
  assert.equal(decision.gapDetected, false)
  assert.equal(decision.nextAcceptedRevision, 5)
})

test('a revisionless event is accepted without a gap', () => {
  const decision = evaluateNativeTabLayoutEvent({
    currentLayout: layoutOf([1, 2]),
    nextLayout: layoutOf([2, 1]),
    eventRevision: undefined,
    acceptedRevision: 5,
  })
  assert.equal(decision.status, 'accepted')
  assert.equal(decision.gapDetected, false)
})

test('runtime resyncs native window handles when a layout revision gap is detected', () => {
  let listener: ((layout: unknown, revision?: number) => void) | undefined
  let revision = 5, reconciliations = 0
  const service = new RendererNativeTabLayoutReconciliationService({ subscribe: callback => {
    listener = callback
    return () => {}
  } })
  service.bind({}, {
    enabled: true, getCurrentLayout: () => layoutOf([1, 2]),
    getWorkspaceLayoutRevision: () => revision,
    applyLayout: () => assert.fail('A gap must recover the complete native tuple'),
    reconcileWindow: snapshot => {
      assert.equal(snapshot, undefined, 'Legacy hints still require a native read')
      reconciliations += 1
      revision = 9
    },
  })
  listener?.(layoutOf([2, 1]), 8)
  assert.equal(reconciliations, 1)
  assert.equal(service.getAcceptedRevision(), 9)
  listener?.(layoutOf([2, 1]), 8)
  assert.equal(reconciliations, 1, 'A stale replay must not cause a recovery loop')
})

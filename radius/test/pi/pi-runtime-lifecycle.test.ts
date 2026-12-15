import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { activePiRuns, hasActivePiRuns } from '../../src/main/lib/pi/pi-run-state'

test('Pi lifecycle observations and reset stay cold without importing the runner', () => {
  const effects: string[] = []
  const source = readFileSync(new URL('../../src/main/lib/pi/pi-runtime-lifecycle.ts', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText
  const exports: { hasActivePiRuns?: () => boolean; resetIdlePiSessions?: () => void } = {}
  vm.runInNewContext(code, { exports, require: (name: string) => {
    if (name.endsWith('provided-tab-context')) return { forgetProvidedTabContext: () => effects.push('forget-context') }
    if (name.endsWith('agent-host-manager')) return { radiusAgentHostManager: { resetIdlePiSessions: () => effects.push('reset-host') } }
    if (name === './pi-run-state') return { hasActivePiRuns }
    throw Error('Unexpected dependency ' + name)
  } })
  assert.equal(exports.hasActivePiRuns?.(), false)
  activePiRuns.set('test', { run: { requestId: 'test', aborted: false } })
  try { assert.equal(exports.hasActivePiRuns?.(), true) } finally { activePiRuns.delete('test') }
  assert.deepEqual(effects, [])
  exports.resetIdlePiSessions?.()
  assert.deepEqual(effects, ['reset-host', 'forget-context'])
})

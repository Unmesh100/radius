// CPU-only adapter benchmark, not input-to-paint or whole-browser latency.
// Uses the actual adapter at each revision and includes its JSON bridge write.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFileSync } from 'node:fs'

const root = fileURLToPath(new URL('../../', import.meta.url))
// Use the compiler already pinned by Vite instead of changing the lockfile for
// a standalone benchmark utility.
const require = createRequire(import.meta.url)
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const baseline = process.argv[2]
if (!/^[a-f0-9]{40}$/.test(baseline ?? '')) throw Error('Pass an exact baseline commit')
const files = ['radius/src/main/browser-runtime/main-appkit-adapter.ts',
  'radius/src/shared/browser-runtime/appkit-projection.ts', 'radius/src/shared/tabs/native-product-groups.ts']
async function adapter(ref) {
  const overrides = new Map(ref ? files.map(file => [resolve(root, file), execFileSync('git', ['show', `${ref}:${file}`], { cwd: root, encoding: 'utf8' })]) : [])
  const result = await build({ entryPoints: [resolve(root, files[0])], bundle: true, write: false,
    platform: 'node', format: 'cjs', tsconfig: resolve(root, 'radius/tsconfig.test.json'),
    plugins: [{ name: 'exact-baseline', setup(builder) {
      builder.onLoad({ filter: /\.ts$/ }, args => overrides.has(args.path)
        ? { contents: overrides.get(args.path), loader: 'ts', resolveDir: resolve(args.path, '..') } : undefined)
    } }] })
  const module = { exports: {} }
  // Use the same realm as structuredClone and native models. A VM realm would
  // introduce prototype differences that production never sees and could turn
  // an equal renderer echo into a spurious native bridge write.
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url))
  return module.exports.MainAppKitAdapter
}
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
const result = { baseline, candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  candidateDirty: Boolean(execFileSync('git', ['diff', '--name-only'], { cwd: root, encoding: 'utf8' }).trim()),
  node: process.version, scope: 'CPU-only main AppKit adapter + simulated JSON bridge; no native UI/paint', measurements: [] }
for (const [label, Adapter] of [['baseline', await adapter(baseline)], ['candidate', await adapter()]]) {
  for (const mode of ['main-only', 'retained-renderer-presentation', 'renderer-echo']) {
  for (const count of [10, 50, 200, 500]) {
    let notify = () => {}, writes = 0, lastState
    let model = freeze({ revision: 1, layoutRevision: 1, ids: Array.from({ length: count }, (_, i) => i + 1), activeTabId: 1,
      states: Array.from({ length: count }, (_, i) => ({ id: i + 1, title: `Page ${i}`, url: `https://example.test/page-${i}`,
        groupId: Math.floor(i / 10) + 1, highlighted: i === 0 })),
      groups: Array.from({ length: Math.ceil(count / 10) }, (_, i) => ({ id: i + 1, title: `Group ${i}`, collapsed: false })),
      layout: { slots: Array.from({ length: count }, (_, i) => ({ id: `s${i + 1}`, root: { kind: 'leaf', id: `c${i + 1}`, tabId: i + 1 } })),
        activeSlotId: 's1', focusedCellId: 'c1' } })
    const port = { show: state => { JSON.stringify(state); lastState = state; writes++; return true },
      update: state => { JSON.stringify(state); lastState = state; writes++; return true }, hide: () => true }
    const session = { getSnapshot: () => ({ model }), subscribe: callback => { notify = callback; callback(); return () => {} } }
    const instance = new Adapter(session, port, () => ({ shellId: label, profileName: 'Bench', dark: false, privateWindow: false, accentColor: '#4285f4' }))
    instance.start()
    if (mode !== 'main-only') instance.present(structuredClone(lastState))
    const initialWrites = writes
    const samples = []
    for (let i = 0; i < 120; i++) {
      const id = i % 2 + 1
      model = freeze({ ...model, revision: i + 2, layoutRevision: i + 2, activeTabId: id,
        states: model.states.map(tab => tab.id > 2 ? tab : freeze({ ...tab, highlighted: tab.id === id })),
        layout: { ...model.layout, activeSlotId: `s${id}`, focusedCellId: `c${id}` } })
      const start = performance.now(); notify()
      if (mode === 'renderer-echo') instance.present({ ...structuredClone(lastState), revision: 1000 + i })
      const elapsed = performance.now() - start
      if (i >= 20) samples.push(elapsed)
    }
    if (writes !== initialWrites + 120) throw Error(`Lost or duplicate publications: ${writes}`)
    instance.dispose()
    const sorted = [...samples].sort((a, b) => a - b)
    result.measurements.push({ label, mode, count, writes, medianMs: sorted[50], p95Ms: sorted[94], samples })
  }
  }
}
console.log(JSON.stringify({ ...result, measurements: result.measurements.map(({ samples, ...row }) => row) }, null, 2))
if (process.argv[3]) writeFileSync(resolve(process.argv[3]), JSON.stringify(result, null, 2))

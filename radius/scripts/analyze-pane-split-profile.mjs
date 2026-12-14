import { readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { summarizeCPU, summarizeNative, summarizeTrace, summarizePaneTransitionReads } from './lib/pane-split-profile.mjs'

const directory = process.argv[2]
if (!directory) throw Error('Usage: node scripts/analyze-pane-split-profile.mjs <capture-directory> [output.json]')
const files = await readdir(directory), report = { schemaVersion: 1, capture: resolve(directory), cpu: {}, native: [] }
for (const file of files.filter(file => file.endsWith('.cpuprofile'))) {
  report.cpu[file] = summarizeCPU(JSON.parse(await readFile(join(directory, file), 'utf8')))
}
const nativeFile = files.includes('native.json') ? 'native.json' : files.includes('result.json') ? 'result.json' : null
if (nativeFile) {
  const result = JSON.parse(await readFile(join(directory, nativeFile), 'utf8'))
  for (const window of result.native ?? []) if (window.trace) {
    report.native.push({ id: window.id, ...summarizeNative(typeof window.trace === 'string' ? JSON.parse(window.trace) : window.trace) })
  }
}
if (files.includes('chromium-trace.json')) {
  const trace = JSON.parse(await readFile(join(directory, 'chromium-trace.json'), 'utf8'))
  report.chromium = summarizeTrace(trace)
  report.paneTransitionReads = summarizePaneTransitionReads(trace)
}
const output = process.argv[3] ?? join(directory, 'analysis.json')
await writeFile(output, JSON.stringify(report, null, 2) + '\n')
console.log(output)

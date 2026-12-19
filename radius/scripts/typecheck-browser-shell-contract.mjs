// Fails when the host preload object (src/preload/lib/browser-shell.ts) drifts
// from the `window.browserShell` declaration in src/renderer/global.d.ts.
// The wider tree still has unrelated type errors, so only diagnostics that can
// weaken this comparison count: anything in the contract file, the preload, or
// global.d.ts; syntax errors anywhere; and unresolved names or modules anywhere
// (an unresolved type silently becomes `any`, which satisfies every check).
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const radiusRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tscPath = resolve(radiusRoot, 'node_modules/typescript/bin/tsc')
const contractFile = 'test/types/browser-shell-contract.ts'
const checkedPaths = [contractFile, 'src/preload/', 'src/renderer/global.d.ts']
// TS1xxx syntax; 2304/2552 cannot find name; 2305/2614/2694/2724 missing export;
// 2307/2792 cannot find module.
const weakeningCode = /error TS(1\d{3}|2304|2305|2307|2552|2614|2694|2724|2792):/

const result = spawnSync(
  process.execPath,
  [tscPath, '-p', 'tsconfig.browser-shell-contract.json', '--noEmit', '--pretty', 'false'],
  { cwd: radiusRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
)
if (result.error) throw result.error

const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
const contractDiagnostics = output
  .split(/\r?\n/)
  .filter((line) => {
    if (!line.includes('error TS')) return false
    const normalized = line.replaceAll('\\', '/')
    return checkedPaths.some((path) => normalized.startsWith(path)) || weakeningCode.test(line)
  })

if (contractDiagnostics.length > 0) {
  console.error(contractDiagnostics.join('\n'))
  console.error('\nwindow.browserShell no longer matches the host preload. Update src/renderer/global.d.ts or the preload.')
  process.exit(1)
}
if (!output.includes('error TS') && result.status !== 0) {
  console.error(output)
  process.exit(result.status ?? 1)
}
console.log('browserShell contract check passed.')

import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import tailwindcss from '@tailwindcss/vite'
import { build, preview, type InlineConfig } from 'vite'
import {
  buildRadiusViteAliases,
  RADIUS_VITE_DEDUPE,
  RADIUS_VITE_RESOLVE_EXTENSIONS,
} from '../../../build/radius-vite-aliases'

const fixtureDir = dirname(fileURLToPath(import.meta.url))
const radiusRoot = resolve(fixtureDir, '../../..')
const repoRoot = resolve(radiusRoot, '..')

// Uses an isolated Electron window and source CSS, with no running Radius app,
// account, prebuilt internal pages, or mocked browser geometry required.
// Run: pnpm -C radius test:first-submit-motion
// Linux needs a display (for example, xvfb-run -a). RADIUS_ELECTRON_EXEC_PATH
// can select an exact local Electron build; otherwise use the installed package.
test('first submitted message stays visible across acceptance and start-screen cleanup', { timeout: 120_000 }, async (t) => {
  const profile = await mkdtemp(resolve(tmpdir(), 'radius-first-submit-motion-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const config: InlineConfig = {
    configFile: false,
    root: fixtureDir,
    cacheDir: resolve(profile, 'vite-cache'),
    logLevel: 'error',
    plugins: [tailwindcss()],
    esbuild: { jsx: 'automatic' },
    resolve: {
      alias: buildRadiusViteAliases({
        rootDir: radiusRoot,
        packagesDir: resolve(repoRoot, 'packages'),
        stubsDir: resolve(radiusRoot, 'src/renderer/shared/inspector-stubs'),
        prependAliases: ['react-dom', 'react'].map((name) => ({
          find: name, replacement: resolve(radiusRoot, 'node_modules', name),
        })),
      }),
      extensions: [...RADIUS_VITE_RESOLVE_EXTENSIONS],
      dedupe: [...RADIUS_VITE_DEDUPE],
    },
    build: {
      outDir: resolve(profile, 'dist'),
      rollupOptions: { input: resolve(fixtureDir, 'first-submit-motion.html') },
    },
    preview: { host: '127.0.0.1', port: 0 },
  }
  await build(config)
  const server = await preview(config)
  t.after(() => new Promise<void>((resolveClose, reject) => {
    server.httpServer.close((error) => error ? reject(error) : resolveClose())
  }))
  const electron = execFileSync(process.execPath, ['scripts/resolve-electron-exec-path.cjs'], {
    cwd: radiusRoot, encoding: 'utf8',
  }).trim()
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_EARLY_REGISTER_SCHEMES
  const { stdout } = await promisify(execFile)(electron, [
    resolve(fixtureDir, 'first-submit-motion-electron.mjs'),
    `${server.resolvedUrls!.local[0]}first-submit-motion.html`,
    profile,
  ], { env, timeout: 100_000, maxBuffer: 2 * 1024 * 1024 })
  const marker = 'FIRST_SUBMIT_MOTION='
  const report = stdout.split('\n').find((line) => line.startsWith(marker))
  assert.ok(report, `Missing browser measurements: ${stdout}`)
  const measurements = JSON.parse(report.slice(marker.length))
  assert.equal(measurements.length, 12)
  assert.deepEqual(measurements.map((measurement: { height: number; reduced: boolean; confirmAt: number }) =>
    [measurement.height, measurement.reduced, measurement.confirmAt]),
  [700, 1200].flatMap(height => [false, true].flatMap(reduced => [40, 100, 560].map(time => [height, reduced, time]))))
})

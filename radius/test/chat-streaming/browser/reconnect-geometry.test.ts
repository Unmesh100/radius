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
// Run: pnpm -C radius test:reconnect-geometry
// Linux needs a display (for example, xvfb-run -a). RADIUS_ELECTRON_EXEC_PATH
// can select an exact local Electron build; otherwise use the installed package.
test('reconnect rows match their deterministic geometry', { timeout: 120_000 }, async (t) => {
  const profile = await mkdtemp(resolve(tmpdir(), 'radius-reconnect-geometry-'))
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
      rollupOptions: { input: resolve(fixtureDir, 'reconnect-geometry.html') },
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
    resolve(fixtureDir, 'reconnect-geometry-electron.mjs'),
    `${server.resolvedUrls!.local[0]}reconnect-geometry.html`,
    profile,
  ], { env, timeout: 100_000, maxBuffer: 2 * 1024 * 1024 })
  const marker = 'RECONNECT_GEOMETRY='
  const report = stdout.split('\n').find((line) => line.startsWith(marker))
  assert.ok(report, `Missing browser measurements: ${stdout}`)
  const measurements = JSON.parse(report.slice(marker.length))
  assert.equal(measurements.length, 6)
  for (const measurement of measurements) {
    await t.test(`${measurement.mode}, ${measurement.width}px`, () => {
      assert.deepEqual(measurement.expectedHeights, [28, 28, 28, 28])
      if (measurement.mode === 'pending') {
        assert.equal(measurement.title, null)
        assert.equal(measurement.expanded, undefined)
        assert.deepEqual(measurement.rowHeights, [])
        assert.deepEqual(measurement.skeletonHeights, [measurement.expectedContentHeight],
          'One placeholder reserves the full response without duplicating reconnect notices')
        return
      }
      assert.deepEqual(measurement.skeletonHeights, [])
      if (measurement.mode === 'active') {
        assert.match(measurement.title, /^Working for /)
        assert.equal(measurement.expanded, undefined, 'The active status is static')
      } else {
        assert.equal(measurement.title, 'Worked')
        assert.equal(measurement.expanded, 'false')
      }
      assert.equal(measurement.rowHeights.length, 4, 'All reconnect notices stay visible')
      assert.deepEqual(measurement.gaps, [8, 8, 8, 8],
        'The first row below the header must match subsequent row gaps')
      assert.deepEqual(measurement.lineHeights, [20, 20, 20, 20])
      assert.deepEqual(measurement.rowHeights, measurement.expectedHeights,
        'Rendered row heights must match the virtualization layout plan')
    })
  }
})

// How this copy of Radius reached the Mac: the website's disk image, the
// install script, or Homebrew. Product analytics sends it with every event so
// onboarding and retention can be compared across the three.
//
// It is worked out once and kept under `userData/install-method`: an
// auto-update replaces the bundle, and with it every trace of the install.

import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { isInstallMethod, resolveInstallMethod, type InstallMethod } from './install-method-evidence'

const HOMEBREW_CASKROOMS = ['/opt/homebrew/Caskroom/radius', '/usr/local/Caskroom/radius']

let resolved: Promise<InstallMethod> | undefined

function bundlePath(): string | undefined {
  return /^(.+?\.app)\/Contents\/MacOS\//u.exec(app.getPath('exe'))?.[1]
}

function readBundleAttributes(path: string): Promise<string> {
  return new Promise(resolve => {
    execFile('/usr/bin/xattr', ['-l', path], { timeout: 2_000 }, (error, stdout) => resolve(error ? '' : stdout))
  })
}

async function detectInstallMethod(): Promise<InstallMethod> {
  if (!app.isPackaged) return 'development'
  if (process.platform !== 'darwin') return 'unknown'

  const stored = join(app.getPath('userData'), 'install-method')
  try {
    const saved = readFileSync(stored, 'utf8').trim()
    if (isInstallMethod(saved)) return saved
  } catch {
    /* not worked out yet */
  }

  const bundle = bundlePath()
  const method = resolveInstallMethod({
    isPackaged: true,
    bundleAttributes: bundle ? await readBundleAttributes(bundle) : '',
    hasHomebrewCaskroom: HOMEBREW_CASKROOMS.some(path => existsSync(path)),
  })
  try {
    mkdirSync(dirname(stored), { recursive: true })
    writeFileSync(stored, method, 'utf8')
  } catch (err) {
    console.warn('[browser-shell:install-method] persist failed:', err)
  }
  return method
}

export function getInstallMethod(): Promise<InstallMethod> {
  return resolved ??= detectInstallMethod().catch((): InstallMethod => 'unknown')
}

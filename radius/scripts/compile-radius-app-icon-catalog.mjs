#!/usr/bin/env node

// Compiles resources/build/icons/Assets.car from the Icon Composer source in
// resources/build/icons/AppIcon.icon. The catalog lets macOS 26+ render the
// Radius app icon in the Default, Dark, Clear and Tinted icon styles.
// radius-prod.icns stays the CFBundleIconFile, the DMG icon and the volume icon.
//
// actool ships only with Xcode 26+, and its output is not byte-for-byte
// reproducible, so the compiled catalog is committed and this script is run by
// hand only when the artwork changes (`pnpm generate:app-icon-catalog`).
// Packaging never runs actool.
//
// actool also writes flat fallback renditions into the catalog, generated from
// the .icon. Current actool releases ignore Chromium's
// --enable-icon-stack-fallback-generation=disabled workaround for substituting
// hand-made bitmaps, so those fallbacks always come from the .icon.

import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const radiusRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const iconsDir = path.join(radiusRoot, 'resources/build/icons')
const iconComposerSource = path.join(iconsDir, 'AppIcon.icon')
const outputCatalog = path.join(iconsDir, 'Assets.car')

// Matches the packaged LSMinimumSystemVersion.
const minimumDeploymentTarget = '13.0'

// `AppIcon` ties together the .icon package name, actool's --app-icon flag and
// CFBundleIconName in electron-builder.yml.
const appIconName = 'AppIcon'

function fail(message) {
  console.error(`[app-icon-catalog] ${message}`)
  process.exit(1)
}

function plistString(xml, key) {
  return xml.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1]
}

const version = spawnSync('xcrun', ['actool', '--output-format=xml1', '--version'], { encoding: 'utf8' })
const actoolVersion = version.status === 0 ? plistString(version.stdout, 'short-bundle-version') : undefined
if (!actoolVersion) fail('Could not run `xcrun actool --version`. Install Xcode 26 or later.')
if (Number.parseInt(actoolVersion, 10) < 26) fail(`actool ${actoolVersion} is too old. Install Xcode 26 or later.`)

const workDir = mkdtempSync(path.join(tmpdir(), 'radius-app-icon-catalog-'))
try {
  // actool names the catalog entry after the .icon package.
  const iconPackage = path.join(workDir, `${appIconName}.icon`)
  cpSync(iconComposerSource, iconPackage, { recursive: true })
  const outputDir = path.join(workDir, 'out')
  mkdirSync(outputDir)

  const compile = spawnSync('xcrun', [
    'actool',
    '--output-format=xml1',
    '--notices',
    '--warnings',
    '--errors',
    '--platform=macosx',
    '--target-device=mac',
    // Use actool's bundled asset frameworks so output does not depend on the host OS.
    '--lightweight-asset-runtime-mode=enabled',
    '--include-all-app-icons',
    `--app-icon=${appIconName}`,
    `--minimum-deployment-target=${minimumDeploymentTarget}`,
    `--output-partial-info-plist=${path.join(workDir, 'partial-info.plist')}`,
    `--compile=${outputDir}`,
    iconPackage,
  ], { encoding: 'utf8' })

  if (compile.status !== 0 || /<key>com\.apple\.actool\.(document\.)?errors<\/key>/.test(compile.stdout)) {
    console.error(compile.stdout)
    console.error(compile.stderr)
    throw new Error('actool failed to compile the app icon catalog.')
  }
  if (/<key>com\.apple\.actool\.warnings<\/key>/.test(compile.stdout)) {
    console.warn(`[app-icon-catalog] actool reported warnings:\n${compile.stdout}`)
  }

  copyFileSync(path.join(outputDir, 'Assets.car'), outputCatalog)
  console.log(`Compiled ${path.relative(radiusRoot, outputCatalog)} with actool ${actoolVersion}.`)
} finally {
  rmSync(workDir, { recursive: true, force: true })
}

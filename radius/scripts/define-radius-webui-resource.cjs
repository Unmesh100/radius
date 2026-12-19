#!/usr/bin/env node

const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

const appRoot = path.join(__dirname, '..')
const surfacesPath = path.join(appRoot, 'src', 'shared', 'radius-core-surfaces', 'surfaces.json')
const capabilitiesPath = path.join(appRoot, 'src', 'shared', 'radius-core-surfaces', 'capabilities.json')
const internalPagesRoot = path.join(appRoot, 'src', 'renderer', 'internal-pages')

function usage() {
  console.log(`Usage:
  pnpm define:radius-webui-resource --name <surface> [--source-page <page>] [--title <title>] [--pattern /route] [--permission radius.foo] [--create-page] [--force]

Example:
  pnpm define:radius-webui-resource --name history --title History --pattern /history --permission radius.history --create-page
`)
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function writeJson(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

function readArgs(argv) {
  const result = {
    patterns: [],
    placements: [],
    permissions: [],
    createPage: false,
    force: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      result.help = true
      continue
    }
    if (arg === '--force') {
      result.force = true
      continue
    }
    if (arg === '--create-page' || arg === '--scaffold-page') {
      result.createPage = true
      continue
    }
    const next = argv[index + 1]
    if (!next || next.startsWith('--')) {
      throw new Error(`Missing value for ${arg}`)
    }
    index += 1
    if (arg === '--name') result.name = next
    else if (arg === '--source-page') result.sourcePage = next
    else if (arg === '--title') result.title = next
    else if (arg === '--pattern') result.patterns.push(next)
    else if (arg === '--placement') result.placements.push(next)
    else if (arg === '--permission') result.permissions.push(next)
    else throw new Error(`Unknown option: ${arg}`)
  }
  return result
}

function normalizeName(value) {
  const name = String(value || '').trim()
  if (!/^[a-z][a-z0-9-]*$/u.test(name)) {
    throw new Error('Surface name must be lowercase kebab-case, for example "history" or "project-diff".')
  }
  return name
}

function normalizePattern(value, surfaceName) {
  const pattern = String(value || '').trim() || `/${surfaceName}`
  if (/^[a-z][a-z0-9+.-]*:/iu.test(pattern)) {
    throw new Error(`Pattern must be scheme-relative, got "${pattern}". Use "/${surfaceName}", not "radius://${surfaceName}/".`)
  }
  return pattern.startsWith('/') ? pattern : `/${pattern}`
}

function titleFromName(name) {
  return name
    .split('-')
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(' ')
}

function unique(values) {
  return [...new Set(values.filter(Boolean))]
}

function pascalCaseName(name) {
  return name
    .split('-')
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join('')
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function writeFileIfMissing(filePath, contents) {
  if (existsSync(filePath)) return false
  writeFileSync(filePath, contents)
  return true
}

function scaffoldInternalPage(sourcePage, title) {
  const sourceDir = path.join(internalPagesRoot, sourcePage)
  mkdirSync(sourceDir, { recursive: true })

  const componentName = `${pascalCaseName(sourcePage)}Page`
  const titleLiteral = JSON.stringify(title)
  const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
`
  const mainTsx = `import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'
import React from 'react'
import { createRoot } from 'react-dom/client'

import { registerInternalPageThemeBootstrap } from '@renderer/lib/internal-pages/theme'
import { installRadiusCoreSurfaceBrowserShellShim } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { SentryErrorBoundary } from '@renderer/lib/observability/SentryErrorBoundary'
import '@renderer/shared/styles/browser-shell.css'

const PAGE_TITLE = ${titleLiteral}

initSentryRenderer()
registerInternalPageThemeBootstrap()
installRadiusCoreSurfaceBrowserShellShim()

function ${componentName}() {
  return (
    <main className="flex h-full min-h-screen items-center justify-center bg-white text-neutral-950 dark:bg-neutral-950 dark:text-neutral-50">
      <h1 className="text-xl font-semibold">{PAGE_TITLE}</h1>
    </main>
  )
}

const rootElement = document.getElementById('app')
if (!rootElement) throw new Error(\`Missing \${PAGE_TITLE} app root\`)

createRoot(rootElement).render(
  <SentryErrorBoundary boundaryName="${sourcePage}-internal-page">
    <${componentName} />
  </SentryErrorBoundary>,
)
`

  const wroteIndex = writeFileIfMissing(path.join(sourceDir, 'index.html'), indexHtml)
  const wroteMain = writeFileIfMissing(path.join(sourceDir, 'main.tsx'), mainTsx)
  return { sourceDir, wroteIndex, wroteMain }
}

function main() {
  const options = readArgs(process.argv.slice(2))
  if (options.help) {
    usage()
    return
  }

  const name = normalizeName(options.name)
  const sourcePage = normalizeName(options.sourcePage || name)
  const title = String(options.title || titleFromName(name)).trim()
  const patterns = unique((options.patterns.length ? options.patterns : [`/${name}`])
    .map((pattern) => normalizePattern(pattern, name)))
  const placements = unique(options.placements.length ? options.placements : ['tab'])
  const requiredPermissions = unique(options.permissions.length ? options.permissions : [`radius.${name}`])

  const surfacesConfig = readJson(surfacesPath)
  const capabilitiesConfig = readJson(capabilitiesPath)
  if (!Array.isArray(surfacesConfig.surfaces)) {
    throw new Error('surfaces.json is missing a surfaces array')
  }
  if (!capabilitiesConfig.surfaces || typeof capabilitiesConfig.surfaces !== 'object') {
    throw new Error('capabilities.json is missing a surfaces object')
  }

  const existingIndex = surfacesConfig.surfaces.findIndex((surface) => surface?.name === name)
  if (existingIndex >= 0 && !options.force) {
    throw new Error(`Surface "${name}" already exists. Re-run with --force to update its WebUI resource declaration.`)
  }

  const nextSurface = {
    name,
    sourcePage,
    path: `pages/${name}/index.html`,
    title,
    placements,
    restore: 'restorable',
    requiredPermissions,
    webUiResource: { patterns },
  }

  if (existingIndex >= 0) {
    surfacesConfig.surfaces[existingIndex] = {
      ...surfacesConfig.surfaces[existingIndex],
      ...nextSurface,
    }
  } else {
    surfacesConfig.surfaces.push(nextSurface)
  }

  surfacesConfig.permissions = unique([
    ...(Array.isArray(surfacesConfig.permissions) ? surfacesConfig.permissions : []),
    ...requiredPermissions,
  ])

  capabilitiesConfig.surfaces[name] = capabilitiesConfig.surfaces[name] || {
    pageChannelGroups: ['radiusCoreApiPage'],
    hostChannelGroups: ['baseHost', 'radiusCoreApiHost'],
    requestGroups: ['runtime', 'capabilities', 'permissions', 'views', 'tabsRead', 'windowsRead'],
    subscriptionGroups: ['runtime', 'permissions', 'tabs', 'windows'],
  }

  writeJson(surfacesPath, surfacesConfig)
  writeJson(capabilitiesPath, capabilitiesConfig)

  const sourceDir = path.join(appRoot, 'src', 'renderer', 'internal-pages', sourcePage)
  if (options.createPage) {
    const scaffold = scaffoldInternalPage(sourcePage, title)
    const created = [
      scaffold.wroteIndex ? 'index.html' : null,
      scaffold.wroteMain ? 'main.tsx' : null,
    ].filter(Boolean)
    if (created.length > 0) {
      console.log(
        `[radius-webui-resources] scaffolded ${path.relative(appRoot, scaffold.sourceDir)} (${created.join(', ')})`,
      )
    } else {
      console.log(`[radius-webui-resources] page already exists at ${path.relative(appRoot, scaffold.sourceDir)}`)
    }
  }

  console.log(`[radius-webui-resources] defined ${name}: ${patterns.join(', ')}`)
  if (!existsSync(sourceDir)) {
    console.log(`[radius-webui-resources] add the page at ${path.relative(appRoot, sourceDir)} or re-run with --create-page`)
  }
  console.log('[radius-webui-resources] next: pnpm build:internal-pages && pnpm check:radius-webui-resources')
}

try {
  main()
} catch (error) {
  console.error('[radius-webui-resources] failed:', error instanceof Error ? error.message : error)
  usage()
  process.exit(1)
}

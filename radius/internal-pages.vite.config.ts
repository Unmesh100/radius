import { readFileSync } from 'node:fs'
import { resolve } from 'path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

import {
  buildRendererSentryDefines,
  createSentrySourceMapPlugin,
  readPackageVersion,
  readSentrySourceMapsEnabled,
} from './build/radius-vite-sentry.ts'
import {
  buildRadiusViteAliases,
  RADIUS_VITE_DEDUPE,
  RADIUS_VITE_RESOLVE_EXTENSIONS,
} from './build/radius-vite-aliases.ts'

// Each Radius Core extension source page is built as its own self-contained bundle so
// that asset URLs resolve correctly once copied into the built-in extension
// (vite's multi-page mode shares an `assets/` dir at outDir root, which would
// not resolve from each surface directory).
//
// Build a single page per invocation, selected by INTERNAL_PAGE.
//   pnpm vite build --config internal-pages.vite.config.ts --mode production
//   INTERNAL_PAGE=chat pnpm vite build --config internal-pages.vite.config.ts
//
// Add new source pages by declaring a Radius Core surface in
// `src/shared/radius-core-surfaces/surfaces.json`.

const PAGE = process.env.INTERNAL_PAGE ?? 'chat'

// A real Chromium frame can precede even the small boot module. Keep a neutral
// canvas in the document until the page can render its own loading state.
function initialPageLoading(): Plugin {
  return {
    name: 'radius:initial-page-loading',
    transformIndexHtml(html) {
      if (PAGE !== 'chat' && PAGE !== 'files') return html
      const markup = readFileSync(resolve(__dirname,
        'src/renderer/internal-pages/shared/initial-loading.html'), 'utf8')
      return html.replace('<div id="app"></div>', `<div id="app">${markup}</div>`)
    },
  }
}

// Mirror the chat-related aliases from electron.vite.config.ts so the
// internal pages can import inspector packages and the shared TipTap composer
// without resolving a second ProseMirror module graph.
//
// Radius lives at the monorepo root. Override with INSPECTOR_REPO to point at a
// different checkout.
const PACKAGES_DIR = process.env.INSPECTOR_REPO
  ? resolve(process.env.INSPECTOR_REPO, 'packages')
  : resolve(__dirname, '../packages')
const STUBS_DIR = resolve(__dirname, 'src/renderer/shared/inspector-stubs')
const packageMetadata = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as Record<string, unknown>
const packageVersion = readPackageVersion(packageMetadata)
const enableSourceMaps = readSentrySourceMapsEnabled()
const rendererSentryDefines = buildRendererSentryDefines(packageMetadata)

const alias = buildRadiusViteAliases({
  rootDir: __dirname,
  packagesDir: PACKAGES_DIR,
  stubsDir: STUBS_DIR,
  includeChatUiSrcRegex: true,
})

/**
 * Pages that split a heavy `main` module behind a tiny boot entry (currently
 * the chat surface) get <link rel="modulepreload"> hints for the dynamic
 * main chunk and its static dependency chain, so the browser starts fetching
 * the app while the boot chunk is still parsing — hydration begins right
 * behind first paint without blocking it.
 */
function preloadDynamicMainChunk(): Plugin {
  return {
    name: 'radius:preload-dynamic-main-chunk',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const html = bundle['index.html']
      if (!html || html.type !== 'asset' || typeof html.source !== 'string') return

      const chunks = Object.values(bundle).filter((item) => item.type === 'chunk')
      const entryFileNames = new Set(
        chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName),
      )
      // Match by facade module (not chunk name): rollup can merge the app
      // facade with another dynamic entry and name the chunk after it.
      const mainChunk = chunks.find(
        (chunk) =>
          chunk.isDynamicEntry
          && (chunk.facadeModuleId?.endsWith(`/internal-pages/${PAGE}/main.tsx`)
            || chunk.moduleIds.some((id) => id.endsWith(`/internal-pages/${PAGE}/main.tsx`))),
      )
      if (!mainChunk) return

      const byFileName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
      const preloadFiles: string[] = []
      const styleFiles: string[] = []
      const queue: string[] = [mainChunk.fileName]
      const seen = new Set<string>()
      while (queue.length > 0) {
        const fileName = queue.shift() as string
        if (seen.has(fileName) || entryFileNames.has(fileName)) continue
        seen.add(fileName)
        preloadFiles.push(fileName)
        const chunk = byFileName.get(fileName)
        for (const css of chunk?.viteMetadata?.importedCss ?? []) {
          if (!styleFiles.includes(css)) styleFiles.push(css)
        }
        for (const dep of chunk?.imports ?? []) queue.push(dep)
      }
      if (preloadFiles.length === 0) return

      const links = [
        ...preloadFiles.map(
          (fileName) => `    <link rel="modulepreload" crossorigin href="./${fileName}">`,
        ),
        ...styleFiles.map(
          (fileName) => `    <link rel="preload" as="style" crossorigin href="./${fileName}">`,
        ),
      ].join('\n')
      html.source = html.source.replace('</head>', `${links}\n  </head>`)
    },
  }
}

export default defineConfig({
  root: resolve(__dirname, `src/renderer/internal-pages/${PAGE}`),
  // Use relative asset URLs so the built HTML works under any scheme/host.
  base: './',
  resolve: {
    alias,
    extensions: [...RADIUS_VITE_RESOLVE_EXTENSIONS],
    dedupe: [...RADIUS_VITE_DEDUPE],
  },
  define: {
    ...rendererSentryDefines,
    __RADIUS_SPLIT_REPLAY__: JSON.stringify(PAGE === 'chat'),
  },
  plugins: [
    initialPageLoading(),
    react(),
    tailwindcss(),
    preloadDynamicMainChunk(),
    createSentrySourceMapPlugin(packageVersion),
  ].filter(Boolean),
  worker: {
    format: 'es',
  },
  build: {
    outDir: resolve(__dirname, `out/internal-pages/${PAGE}`),
    emptyOutDir: true,
    sourcemap: enableSourceMaps,
    assetsDir: 'assets',
    rollupOptions: {
      input: resolve(__dirname, `src/renderer/internal-pages/${PAGE}/index.html`),
    },
  },
})

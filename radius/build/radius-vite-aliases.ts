import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

export type RadiusViteAlias = {
  find: string | RegExp
  replacement: string
}

export const RADIUS_VITE_DEDUPE = [
  'react',
  'react-dom',
  'i18next',
  'react-i18next',
  '@tiptap/core',
  '@tiptap/extension-mention',
  '@tiptap/extension-placeholder',
  '@tiptap/pm',
  '@tiptap/react',
  '@tiptap/starter-kit',
  '@tiptap/suggestion',
  'prosemirror-state',
  'prosemirror-model',
  'prosemirror-view',
  'prosemirror-transform',
] as const

export const RADIUS_VITE_RESOLVE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'] as const

export function buildRadiusViteAliases(input: {
  rootDir: string
  packagesDir: string
  releaseKitPackagesDir?: string
  stubsDir: string
  includeMainPreloadAliases?: boolean
  includeWorkspaceMainOnlyAliases?: boolean
  includeChatUiSrcRegex?: boolean
  prependAliases?: RadiusViteAlias[]
}): RadiusViteAlias[] {
  const aliases: RadiusViteAlias[] = [
    ...(input.prependAliases ?? []),
  ]

  if (input.includeMainPreloadAliases) {
    aliases.push(
      { find: '@main', replacement: resolve(input.rootDir, 'src/main') },
      { find: '@preload', replacement: resolve(input.rootDir, 'src/preload') },
    )
  }

  aliases.push(
    { find: '@renderer', replacement: resolve(input.rootDir, 'src/renderer') },
    { find: '@shared', replacement: resolve(input.rootDir, 'src/shared') },
    // The packages below resolve from radius/node_modules, so each one must stay
    // declared in radius/package.json. Vite bundles them into the renderer, so
    // declare them under devDependencies: electron-builder copies everything in
    // dependencies, with its whole dependency tree, into the packaged app.
    { find: '@devicon/react', replacement: resolve(input.rootDir, 'node_modules/@devicon/react') },
    { find: '@pierre/diffs/worker/worker.js', replacement: resolve(input.rootDir, 'node_modules/@pierre/diffs/dist/worker/worker.js') },
    { find: '@pierre/diffs/edit', replacement: resolve(input.rootDir, 'node_modules/@pierre/diffs/dist/edit/index.js') },
    { find: '@pierre/diffs/react', replacement: resolve(input.rootDir, 'node_modules/@pierre/diffs/dist/react/index.js') },
    { find: '@pierre/diffs', replacement: resolve(input.rootDir, 'node_modules/@pierre/diffs') },
    { find: '@tiptap/core', replacement: resolve(input.rootDir, 'node_modules/@tiptap/core') },
    { find: '@tiptap/extension-mention', replacement: resolve(input.rootDir, 'node_modules/@tiptap/extension-mention') },
    { find: '@tiptap/extension-placeholder', replacement: resolve(input.rootDir, 'node_modules/@tiptap/extension-placeholder') },
    { find: '@tiptap/pm', replacement: resolve(input.rootDir, 'node_modules/@tiptap/pm') },
    { find: '@tiptap/react', replacement: resolve(input.rootDir, 'node_modules/@tiptap/react') },
    { find: '@tiptap/starter-kit', replacement: resolve(input.rootDir, 'node_modules/@tiptap/starter-kit') },
    { find: '@tiptap/suggestion', replacement: resolve(input.rootDir, 'node_modules/@tiptap/suggestion') },
    { find: 'clsx', replacement: resolve(input.rootDir, 'node_modules/clsx') },
    { find: 'diff', replacement: resolve(input.rootDir, 'node_modules/diff') },
    { find: 'framer-motion', replacement: resolve(input.rootDir, 'node_modules/framer-motion/dist/es/index.mjs') },
    { find: 'lucide-react', replacement: resolve(input.rootDir, 'node_modules/lucide-react/dist/esm/lucide-react.js') },
    { find: 'react-markdown', replacement: resolve(input.rootDir, 'node_modules/react-markdown') },
    { find: 'remark-gfm', replacement: resolve(input.rootDir, 'node_modules/remark-gfm') },
    { find: 'streamdown', replacement: resolve(input.rootDir, 'node_modules/streamdown') },
    { find: 'tailwind-merge', replacement: resolve(input.rootDir, 'node_modules/tailwind-merge') },
    { find: '@inspector/brand-icons/glyphs', replacement: resolve(input.packagesDir, 'brand-icons/src/glyphs.ts') },
    { find: '@inspector/brand-icons/file-icons', replacement: resolve(input.packagesDir, 'brand-icons/src/file-icons/index.mts') },
    { find: '@inspector/brand-icons', replacement: resolve(input.packagesDir, 'brand-icons/src/index.tsx') },
    { find: '@inspector/contracts/cloud-agents', replacement: resolve(input.packagesDir, 'contracts/src/cloud-agents.ts') },
    { find: '@inspector/contracts', replacement: resolve(input.packagesDir, 'contracts/src/index.ts') },
    { find: /^@inspector\/ghostty-terminal\/ghostty-vt\.wasm/, replacement: resolve(input.packagesDir, 'ghostty-terminal/assets/ghostty-vt.wasm') },
    { find: /^@inspector\/ghostty-terminal$/, replacement: resolve(input.packagesDir, 'ghostty-terminal/src/index.ts') },
    { find: '@inspector/profile-extractor', replacement: resolve(input.packagesDir, 'profile-extractor/src/index.ts') },
    { find: '@sandbox-technologies/radius-cli/protocol', replacement: resolve(input.packagesDir, 'radius-cli/src/protocol.ts') },
    { find: '@inspector/chat-agents', replacement: resolve(input.packagesDir, 'chat-agents/src/index.ts') },
    { find: '@inspector/chat-core/agent/browser-harness', replacement: resolve(input.packagesDir, 'chat-core/src/agent/browser-harness.ts') },
    { find: '@inspector/chat-core/agent/canonical-radius-events', replacement: resolve(input.packagesDir, 'chat-core/src/agent/canonical-radius-events.ts') },
    { find: '@inspector/chat-core/agent/mcp', replacement: resolve(input.packagesDir, 'chat-core/src/agent/mcp.ts') },
    { find: '@inspector/chat-core/agent/shell-command-summary', replacement: resolve(input.packagesDir, 'chat-core/src/agent/shell-command-summary.ts') },
    { find: '@inspector/chat-core/composer-keybindings', replacement: resolve(input.packagesDir, 'chat-core/src/composerKeybindings.ts') },
    { find: '@inspector/chat-core/model-picker', replacement: resolve(input.packagesDir, 'chat-core/src/modelPickerResolver.ts') },
    { find: '@inspector/chat-core/thinking-level-indicator', replacement: resolve(input.packagesDir, 'chat-core/src/thinkingLevelIndicator.ts') },
    { find: '@inspector/chat-core/visualization', replacement: resolve(input.packagesDir, 'chat-core/src/visualization.ts') },
    { find: '@inspector/chat-core/agent-error', replacement: resolve(input.packagesDir, 'chat-core/src/agent-error.ts') },
    { find: '@inspector/chat-core', replacement: resolve(input.packagesDir, 'chat-core/src/index.ts') },
  )

  if (input.includeWorkspaceMainOnlyAliases) {
    const releaseKitPackagesDir = input.releaseKitPackagesDir ?? input.packagesDir
    const workspaceDesktopEntry = resolve(releaseKitPackagesDir, 'desktop-updates/src/index.ts')
    if (existsSync(workspaceDesktopEntry)) {
      aliases.push(
        { find: '@sandbox-technologies/release-kit/electron', replacement: resolve(releaseKitPackagesDir, 'desktop-updates/src/electron.ts') },
        { find: '@sandbox-technologies/release-kit/desktop', replacement: workspaceDesktopEntry },
      )
    }
  }

  if (input.includeChatUiSrcRegex) {
    aliases.push({
      find: /^@inspector\/chat-ui\/src\/(.*)$/,
      replacement: resolve(input.packagesDir, 'chat-ui/src/$1'),
    })
  }

  aliases.push(
    { find: '@inspector/chat-ui/styles/t3-picker.css', replacement: resolve(input.packagesDir, 'chat-ui/src/styles/t3-picker.css') },
    { find: '@inspector/chat-ui/styles/composer.css', replacement: resolve(input.packagesDir, 'chat-ui/src/styles/composer.css') },
    { find: '@inspector/chat-ui/styles/file-icons.css', replacement: resolve(input.packagesDir, 'chat-ui/src/styles/file-icons.css') },
    { find: '@inspector/chat-ui/styles/tiptap-placeholder.css', replacement: resolve(input.packagesDir, 'chat-ui/src/styles/tiptap-placeholder.css') },
    { find: '@inspector/chat-ui/styles/streaming-tokens.css', replacement: resolve(input.packagesDir, 'chat-ui/src/styles/streaming-tokens.css') },
    { find: '@inspector/chat-ui/tools', replacement: resolve(input.packagesDir, 'chat-ui/src/tools/index.ts') },
    { find: '@inspector/chat-ui/contexts', replacement: resolve(input.packagesDir, 'chat-ui/src/contexts/index.ts') },
    { find: '@inspector/chat-ui/hooks', replacement: resolve(input.packagesDir, 'chat-ui/src/hooks/index.ts') },
    { find: '@inspector/chat-ui/helpers', replacement: resolve(input.packagesDir, 'chat-ui/src/helpers/index.ts') },
    { find: '@inspector/chat-ui/styles', replacement: resolve(input.packagesDir, 'chat-ui/src/styles/index.ts') },
    { find: '@inspector/chat-ui/components', replacement: resolve(input.packagesDir, 'chat-ui/src/components/index.ts') },
    { find: '@inspector/chat-ui/composer', replacement: resolve(input.packagesDir, 'chat-ui/src/composer/index.ts') },
    { find: '@inspector/chat-ui/markdown', replacement: resolve(input.packagesDir, 'chat-ui/src/markdown/index.ts') },
    { find: '@inspector/chat-ui/agent-items/seti-file-icon', replacement: resolve(input.packagesDir, 'chat-ui/src/agent-items/setiFileIcon.tsx') },
    { find: '@inspector/chat-ui/agent-items', replacement: resolve(input.packagesDir, 'chat-ui/src/agent-items/index.ts') },
    { find: '@inspector/chat-ui/shells', replacement: resolve(input.packagesDir, 'chat-ui/src/shells/index.ts') },
    { find: '@inspector/chat-ui/UserMessage', replacement: resolve(input.packagesDir, 'chat-ui/src/UserMessage/index.ts') },
    { find: '@inspector/chat-ui', replacement: resolve(input.packagesDir, 'chat-ui/src/index.ts') },
    { find: '@inspector/ui', replacement: resolve(input.stubsDir, 'ui.tsx') },
    { find: '@inspector/logger', replacement: resolve(input.stubsDir, 'logger.ts') },
  )

  return aliases
}

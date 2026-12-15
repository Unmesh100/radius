import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { isNewtabUrl } from '../../src/shared/internal-pages/urls.ts'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const rendererRoot = resolve(repoRoot, 'src/renderer')

function readBrowserShellSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

function readRendererSources(dir = rendererRoot): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return readRendererSources(path)
    if (!entry.isFile() || !/\.[cm]?[tj]sx?$/.test(entry.name)) return []
    return readFileSync(path, 'utf8')
  })
}

test('fullscreen chat terminal button lives in chrome beside the address bar', () => {
  const topBarSource = readBrowserShellSource('src/renderer/features/shell/components/browser-top-bar.tsx')
  const cellTopBarSource = readBrowserShellSource('src/renderer/features/shell/components/browser-cell-top-bar.tsx')
  const chatSurfaceSource = readChatPageSource('main.tsx', 'use-chat-page-bridge.ts', 'use-chat-focus.ts')
  const chatProjectTerminalDockSource = readBrowserShellSource('src/renderer/features/chat/hooks/use-chat-project-terminal-dock.ts')
  const chatCommandBridgeSource = readBrowserShellSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const shortcutProviderSource = readBrowserShellSource('src/renderer/lib/shortcuts/browser-shortcuts-provider.tsx')
  const newtabSource = readBrowserShellSource('src/renderer/internal-pages/newtab/NewTab.tsx')

  assert.match(shortcutProviderSource, /export function useRunBrowserShortcut/)
  assert.match(topBarSource, /onToggleTerminal\?: \(\) => void/)
  assert.match(cellTopBarSource, /const showTerminalChromeButton = chatAddressBarDisplay !== null/)
  assert.match(cellTopBarSource, /showTerminalToggleButton=\{showTerminalChromeButton\}/)
  assert.match(cellTopBarSource, /terminalToggleDisabled=\{!canToggleTerminal\}/)
  assert.match(cellTopBarSource, /const terminalProjectPath = chatAddressBarDisplay\?\.projectPath \?\? null/)
  assert.match(cellTopBarSource, /const canToggleTerminal = Boolean\(tab && chatAddressBarDisplay\)/)
  assert.match(cellTopBarSource, /function postTerminalToggleToWebContents/)
  assert.match(cellTopBarSource, /cell\.webContents \?\? frame\.getWebContentsById\(tab\.tabId\)/)
  assert.match(cellTopBarSource, /postTerminalToggleToWebContents\(targetWebContents, options\)/)
  assert.match(cellTopBarSource, /browser-shell:newtab-terminal-toggle/)
  // terminal.toggle was retired (migrated to terminal.split-down by
  // main/features/settings/retired-terminal-config.ts); the chrome button is
  // the remaining toggle entry point, so the cell must not rebind the shortcut.
  assert.doesNotMatch(cellTopBarSource, /useBrowserShortcut\('terminal\.toggle'/)
  assert.match(cellTopBarSource, /browser-shell:project-terminal-toggle/)
  assert.match(cellTopBarSource, /browserTabId: tab\.tabId/)
  assert.match(cellTopBarSource, /focusIfOpen/)
  assert.match(topBarSource, /<ExtensionActionToolbar/)
  assert.match(topBarSource, /\{showTerminalToggleButton \? \(/)
  assert.match(topBarSource, /onClick=\{onToggleTerminal\}/)
  assert.match(topBarSource, /disabled=\{terminalToggleDisabled\}/)
  assert.match(topBarSource, /aria-label="Toggle terminal"/)
  assert.match(topBarSource, /<SquareTerminal className="size-\[17px\]" \/>/)
  assert.doesNotMatch(topBarSource, /runBrowserShortcut\('terminal\.toggle'\)/)
  assert.match(chatSurfaceSource, /'chat:toggle-terminal'/)
  assert.match(chatSurfaceSource, /<ProjectTerminalDock[\s\S]*allowHomeDirectory/)
  assert.match(chatSurfaceSource, /projectLabel=\{projectLabel\}/)
  assert.match(chatProjectTerminalDockSource, /browser-shell:project-terminal-toggle/)
  assert.match(chatProjectTerminalDockSource, /detail\?\.browserTabId !== activeBrowserTabId/)
  assert.doesNotMatch(chatProjectTerminalDockSource, /useBrowserShortcut\('terminal\.toggle'/)
  assert.match(chatCommandBridgeSource, /browser-shell:newtab-terminal-toggle/)
  assert.match(chatCommandBridgeSource, /newtab:toggle-terminal', payload/)
  assert.match(newtabSource, /newtab:toggle-terminal/)
  assert.match(newtabSource, /<ProjectTerminalDock[\s\S]*allowHomeDirectory/)
  assert.match(newtabSource, /const terminalProjectPath = isWorktreeUnavailable \? null : projectAttachment\.projectPath \?\? null/)
  assert.match(newtabSource, /projectLabel=\{terminalProjectLabel\}/)
  assert.match(newtabSource, /projectPath=\{terminalProjectPath\}/)
  assert.match(newtabSource, /const closeTerminalAndFocusInput = React\.useCallback/)
  assert.match(newtabSource, /onClose=\{closeTerminalAndFocusInput\}/)
  assert.match(newtabSource, /focusPageEditor\(inputRef\.current\)/)
  assert.doesNotMatch(newtabSource, /<SquareTerminal/)
  assert.doesNotMatch(
    chatSurfaceSource,
    /terminalFeature|\bSquareTerminal\b|Attach a project to open terminal/,
  )
})

test('fullscreen chat does not inherit the newtab bookmarks bar', () => {
  const cellTopBarSource = readBrowserShellSource('src/renderer/features/shell/components/browser-cell-top-bar.tsx')
  const chatHostSource = readBrowserShellSource('src/renderer/features/chat/host/browser-shell-chat-host.tsx')
  const chatContextSource = readBrowserShellSource('src/renderer/features/chat/context/chat-conversations-context.tsx')
  const chatSelectorsSource = readBrowserShellSource('src/renderer/features/chat/host/browser-shell-chat-host-selectors.ts')
  const chatChromeStateSource = readBrowserShellSource('src/renderer/features/chat/host/hooks/use-chat-chrome-state.ts')
  const chatCommandBridgeSource = readBrowserShellSource('src/renderer/features/tabs/hooks/chat-command-bridge.ts')
  const chatHostReducerSource = readBrowserShellSource('src/renderer/features/chat/host/browser-shell-chat-host-reducer.ts')

  assert.match(cellTopBarSource, /useChatChromeState/)
  assert.match(cellTopBarSource, /chatChromeState=\{chatChromeState\}/)
  assert.match(cellTopBarSource, /const chatAddressBarDisplay = chatChromeState\.addressBarDisplay/)
  assert.match(cellTopBarSource, /const newtab = isNewtabUrl\(cell\.cellUrl\)/)
  assert.match(cellTopBarSource, /const showNewtabBookmarks = newtab && !chatChromeState\.hasMessageActivity/)
  assert.match(cellTopBarSource, /useBookmarksBarItems\(shouldShowBookmarkBar \? cell\.webContents : null\)/)
  assert.match(
    cellTopBarSource,
    /const bookmarkBarItems = shouldShowBookmarkBar \? bookmarksBar\.items : undefined/,
  )
  assert.doesNotMatch(cellTopBarSource, /parseChatPageUrl/)
  assert.doesNotMatch(cellTopBarSource, /conversationHasMessageActivity/)
  assert.match(chatChromeStateSource, /const routedConversationId = React\.useMemo\(\(\) => parseChatPageUrl\(cellUrl\), \[cellUrl\]\)/)
  assert.match(chatChromeStateSource, /const surfaceConversationId = routedConversationId \?\? fallbackConversationId/)
  assert.match(chatChromeStateSource, /activeConversationIdByBrowserTabId\[browserTabId\] \?\? null/)
  assert.match(chatChromeStateSource, /deriveChatAddressBarDisplayMetadata/)
  assert.match(chatChromeStateSource, /conversationHasMessageActivity\(chatHostState, surfaceConversationId\)/)
  assert.doesNotMatch(chatChromeStateSource, /tabExtrasById\[browserTabId\]\?\.activeConversationId/)
  assert.match(chatHostSource, /markConversationMessageActivity: \(scopeId: string, conversationId: string, timestamp\?: number\) => void/)
  assert.match(chatHostSource, /const markConversationMessageActivity = rendererChatConversationService\.markConversationMessageActivity/)
  assert.match(chatContextSource, /markConversationMessageActivity: host\.markConversationMessageActivity/)
  assert.match(chatSelectorsSource, /export function conversationHasMessageActivity/)
  assert.match(chatSelectorsSource, /return typeof found\?\.conversation\.lastMessageAt === 'number'/)
  assert.match(chatCommandBridgeSource, /mergeRestoredChatHistory\([\s\S]*?if \(messages\.length\) getDeps\(\)\.markConversationMessageActivity\(context\.identity\.scopeId, selected\.conversation\.id\)/)
  // Sends mark activity through beginConversationTurn, which stamps lastMessageAt.
  assert.match(chatHostReducerSource, /case 'beginConversationTurn': \{[\s\S]*?lastMessageAt: action\.timestamp/)
  assert.match(chatCommandBridgeSource, /beginConversationTurn\(\s*session\.identity\.scopeId,\s*session\.identity\.conversation\.id,\s*session\.context\.runtime,\s*\)[\s\S]*BrowserShellStreamingSessionService\.sendMessage/)
  assert.doesNotMatch(cellTopBarSource, /useBookmarksBarItems\(newtab \? cell\.webContents : null\)/)
  assert.doesNotMatch(cellTopBarSource, /const showNewtabBookmarks = newtab && chatAddressBarDisplay === null/)
  assert.equal(isNewtabUrl('radius://chat/?id=chat-1'), false)
})

test('terminal popout URLs render through the Radius Core extension contentview', () => {
  const cellContentSource = readBrowserShellSource('src/renderer/features/shell/components/browser-cell-content.tsx')
  const splitCellSource = readBrowserShellSource('src/renderer/features/shell/components/browser-split-cell.tsx')

  assert.doesNotMatch(cellContentSource, /TerminalPopoutSurface/)
  assert.doesNotMatch(cellContentSource, /parseTerminalPopoutPageUrl/)
  assert.match(cellContentSource, /\{webContents \? \(/)
  assert.match(cellContentSource, /<ContentViewportPane/)
  assert.doesNotMatch(cellContentSource, /import \{ ChatSplitSurface \}/)
  assert.doesNotMatch(cellContentSource, /<ChatSplitSurface/)
  assert.doesNotMatch(splitCellSource, /parseTerminalPopoutPageUrl|terminalPopout/)
  assert.doesNotMatch(splitCellSource, /chatButtonEligible|chatButtonAvailable/)
})

test('chat URL cells promote route ids into the active conversation surface', () => {
  const page = readChatPageSource('use-chat-page-bridge.ts', 'use-chat-session.ts', 'main.tsx')
  const chatHostSource = readBrowserShellSource('src/renderer/features/chat/host/browser-shell-chat-host.tsx')
  const conversationServiceSource = readBrowserShellSource(
    'src/renderer/features/chat/host/renderer-chat-conversation-service.ts',
  )
  const setActiveConversationBody =
    chatHostSource.match(/const setActiveConversation = React\.useCallback\([\s\S]*?\n\s{2}const removeConversation =/)?.[0] ?? ''

  assert.match(page, /useChatPageRouteChange\(chatId,/)
  assert.match(page, /if \(chatId && payload\.route\.chatId !== chatId\) return/)
  assert.match(chatHostSource, /chatPageSurfaceBinding\(browserTabId, conversationId\)/)
  assert.match(conversationServiceSource, /export function chatPageSurfaceBinding/)
  assert.match(chatHostSource, /browserShellTabExtrasStore\.updateExtras\([\s\S]*activeConversationId/)
  assert.doesNotMatch(setActiveConversationBody, /activeConversationIdByBrowserViewId/)
})

test('newtab URL helper still identifies stateful newtab routes', () => {
  assert.equal(isNewtabUrl('radius://chat/'), true)
  assert.equal(isNewtabUrl('radius://chat/?projectAttached=1#ready'), true)
  assert.equal(isNewtabUrl('radius://newtab/'), true)
  assert.equal(isNewtabUrl('radius://newtab'), true)
  assert.equal(isNewtabUrl('radius://newtab/?projectAttached=1#ready'), true)
  assert.equal(isNewtabUrl('radius://newtab/start-chat?prompt=hello'), false)
  assert.equal(isNewtabUrl('radius://chat/?id=abc'), false)
  assert.equal(isNewtabUrl('https://example.com'), false)
})

test('native shell chat projection is read-only', () => {
  const chatHostSource = readBrowserShellSource('src/renderer/features/chat/host/browser-shell-chat-host.tsx')
  const chatShellServiceSource = readBrowserShellSource(
    'src/renderer/features/chat/host/renderer-chat-shell-service.ts',
  )
  const conversationServiceSource = readBrowserShellSource(
    'src/renderer/features/chat/host/renderer-chat-conversation-service.ts',
  )
  const nativeApplicationControllerSource = readBrowserShellSource(
    'src/renderer/features/native-shell/native-browser-shell-application-controller.ts',
  )

  assert.doesNotMatch(chatHostSource, /rendererChatShellService\.(?:bindCommands|releaseCommands)/)
  assert.doesNotMatch(chatHostSource, /getFinderTargetState: actions\.getFinderTargetState/)
  assert.match(chatShellServiceSource, /rendererChatHostStore/)
  assert.doesNotMatch(chatShellServiceSource, /rendererChatConversationService/)
  assert.doesNotMatch(chatShellServiceSource, /activeConversationIdByBrowserViewId/)
  assert.match(chatShellServiceSource, /activeConversationIdByBrowserTabId/)
  assert.doesNotMatch(chatShellServiceSource, /setActiveConversation|openConversationForSurface/)
  assert.match(conversationServiceSource, /class RendererChatConversationService/)
  assert.doesNotMatch(conversationServiceSource, /readonly openDocked/)
  assert.doesNotMatch(conversationServiceSource, /from 'react'/)
  assert.doesNotMatch(
    nativeApplicationControllerSource,
    /useChatHost|useTabFinderTargetStateGetter/,
  )
})

test('browser-shell empty chat uses the shared desktop empty state', () => {
  const chatSurfaceSource = readBrowserShellSource('src/renderer/features/chat/components/chat-surface.tsx')
  const rendererSources = readRendererSources()

  assert.doesNotMatch(
    chatSurfaceSource,
    /Ask the Radius agent a question\. Conversations are saved locally to\s+this profile\./,
  )
  assert.doesNotMatch(chatSurfaceSource, /renderEmptyState=\{/)
  assert.doesNotMatch(chatSurfaceSource, /CapabilityPillsEmptyState/)
  assert.doesNotMatch(rendererSources.join('\n'), /function CapabilityPillsEmptyState/)
  assert.doesNotMatch(rendererSources.join('\n'), /Reference code/)
})

test('browser-shell transcript uses shared desktop-parity agent rendering', () => {
  const rendererSource = readBrowserShellSource('src/renderer/features/chat/components/agent-item-renderer.tsx')

  assert.match(rendererSource, /SharedAgentItemRenderer/)
  assert.doesNotMatch(rendererSource, /const markdownComponents\s*=/)
  assert.doesNotMatch(rendererSource, /function ToolItemView/)
})

test('browser-shell sticky user-message scrim follows the shared chat theme', () => {
  const stylesSource = readBrowserShellSource('src/renderer/shared/styles/browser-shell.css')

  assert.match(
    stylesSource,
    /--chat-canvas-scrim:\s*color-mix\(in srgb,\s*var\(--pane-bg-solid\)\s*88%,\s*transparent\);/,
  )
  assert.match(
    stylesSource,
    /--chat-canvas-scrim:\s*color-mix\(in srgb,\s*var\(--pane-bg-solid\)\s*84%,\s*transparent\);/,
  )
  assert.doesNotMatch(stylesSource, /--chat-canvas-scrim:\s*rgba\(252,\s*252,\s*251,\s*0\.9\);/)
  assert.doesNotMatch(stylesSource, /--chat-canvas-scrim:\s*rgba\(15,\s*15,\s*15,\s*0\.86\);/)
})

test('fullscreen chat hides the floating generating tab above follow-up input', () => {
  const layoutSource = readBrowserShellSource('src/renderer/features/chat/components/chat-surface-layout.tsx')
  const stylesSource = readBrowserShellSource('src/renderer/shared/styles/browser-shell.css')

  assert.match(layoutSource, /data-browser-shell-chat-presentation=\{presentation\}/)
  assert.match(
    stylesSource,
    /\[data-browser-shell-chat-presentation='fullscreen'\]\s+\.generating-indicator\s*\{[^}]*display:\s*none;/s,
  )
})

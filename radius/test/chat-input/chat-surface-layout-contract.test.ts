import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import {
  getChatInputBackingBottomExtensionPx,
} from '../../src/renderer/features/chat/components/chat-input-backing-geometry'

const layoutPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/components/chat-surface-layout.tsx',
)
const providersPath = join(
  import.meta.dirname,
  '../../src/renderer/app/browser-renderer-base-providers.tsx',
)
const browserShellCssPath = join(
  import.meta.dirname,
  '../../src/renderer/shared/styles/browser-shell.css',
)
const chatSurfacePath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/components/chat-surface.tsx',
)
const chatBranchDropdownPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/components/chat-branch-dropdown.tsx',
)
const projectGitBranchMenuPath = join(
  import.meta.dirname,
  '../../src/renderer/features/project-git/components/project-git-branch-menu.tsx',
)
const nativeTooltipPath = join(
  import.meta.dirname,
  '../../src/renderer/components/native-tooltip.tsx',
)
const projectGitBranchMenuPortalPath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/newtab/components/project-git-branch-menu-portal.tsx',
)
const chatSurfaceHelpersPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/components/chat-surface.helpers.ts',
)
const inputFrameHeightVarHookPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/host/hooks/use-input-frame-height-var.ts',
)
const newtabPagePath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/newtab/NewTab.tsx',
)
const chatBootShellPath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/chat/boot-shell.ts',
)
const splitCellPath = join(
  import.meta.dirname,
  '../../src/renderer/features/shell/components/browser-split-cell.tsx',
)
const diffDockPath = join(
  import.meta.dirname,
  '../../src/renderer/features/project-git/diff/components/project-git-diff-dock.tsx',
)
const diffDrawerPath = join(
  import.meta.dirname,
  '../../src/renderer/features/project-git/diff/components/project-git-diff-drawer.tsx',
)
const scrollableTranscriptPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/shells/ChatScrollableTranscript.tsx',
)
const chatPageShellPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/shells/ChatPageShell.tsx',
)
const permissionSelectorPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/composer/PermissionSelector.tsx',
)
const chatInputPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/composer/ChatInput.tsx',
)
const attachmentCardPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/components/AttachmentCard.tsx',
)
const chatBrowserThemePath = join(
  import.meta.dirname,
  '../../../packages/ui/src/chat-browser-theme.ts',
)

test('attachment cards and icon tiles use opaque surfaces in every chat theme', async () => {
  const [cardSource, cssSource, themeSource] = await Promise.all([
    readFile(attachmentCardPath, 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
    readFile(chatBrowserThemePath, 'utf8'),
  ])

  assert.match(
    cardSource,
    /bg-\[var\(--chat-attachment-card-bg,#f5f5f5\)\]/,
    'all attachment types should resolve their outer card through one opaque semantic token',
  )
  assert.doesNotMatch(
    cardSource,
    /bg-\[var\(--chat-surface-muted,#f5f5f5\)\]/,
    'attachment cards should not reuse the translucent muted overlay token',
  )
  assert.match(
    cardSource,
    /bg-\[var\(--chat-attachment-icon-bg,#fff\)\]/,
    'all attachment types should resolve their leading tile through one semantic token',
  )
  assert.match(
    cssSource,
    /:root \{[\s\S]*?--chat-attachment-card-bg: #f0f1f1;[\s\S]*?--chat-attachment-icon-bg: #ffffff;/,
    'the browser shell light root should keep attachment cards opaque and icon tiles white',
  )
  assert.match(
    cssSource,
    /:root\.dark \{[\s\S]*?--chat-attachment-card-bg: #222222;[\s\S]*?--chat-attachment-icon-bg: #000000;/,
    'the authoritative dark root should keep attachment cards opaque and icon tiles absolute black',
  )
  assert.match(
    cssSource,
    /\.window-frame\[data-private-browsing='true'\]:not\(\[data-app-mode='pwa'\]\) \{[\s\S]*?--chat-attachment-card-bg: #222222;[\s\S]*?--chat-attachment-icon-bg: #000000;/,
    'the private host palette should match the main dark chat attachment card and icon surfaces',
  )
  assert.match(
    themeSource,
    /light:[\s\S]*?'--chat-attachment-card-bg': '#f0f1f1'[\s\S]*?'--chat-attachment-icon-bg': '#ffffff'/,
    'the reusable light chat theme should define the same opaque card and white tile',
  )
  assert.match(
    themeSource,
    /dark:[\s\S]*?'--chat-attachment-card-bg': '#222222'[\s\S]*?'--chat-attachment-icon-bg': '#000000'/,
    'the reusable dark chat theme should define the same opaque card and absolute-black tile',
  )
})

test('private side chat matches main dark chat sent surfaces', async () => {
  const [cssSource, surfaceSource] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readChatPageSource('main.tsx', 'use-chat-composer.tsx'),
  ])

  assert.match(
    surfaceSource,
    /buildChatSurfaceAccentStyle\(profileColorHex\)/,
    'side chat should use the same profile color sent to the main chat document',
  )
  assert.doesNotMatch(
    surfaceSource,
    /GRAPHITE_LOADER_FALLBACK/,
    'side chat should not replace the Graphite chat accent with the blue loader color',
  )
  assert.match(
    cssSource,
    /\.window-frame\[data-private-browsing='true'\]:not\(\[data-app-mode='pwa'\]\) \{[\s\S]*?--chat-input-send-bg: var\(--profile-color, #7DAFEF\);[\s\S]*?--chat-input-send-trace: color-mix\(in srgb, var\(--chat-input-send-bg\) 56%, white\);[\s\S]*?--chat-canvas: #0F0F0F;[\s\S]*?--chat-user-bubble-bg: color-mix\(in srgb, var\(--chat-input-send-bg\) 24%, var\(--chat-canvas\)\);[\s\S]*?--chat-attachment-card-bg: #222222;[\s\S]*?--chat-input-send-fg: #ffffff;/,
    'private side chat should use the main dark chat canvas, sent bubble, attachment, and send-control palette',
  )
})

test('chat surface input wrapper matches desktop docked and fullscreen geometry', async () => {
  const [source, inputFrameHeightVarSource, cssSource] = await Promise.all([
    readFile(layoutPath, 'utf8'),
    readFile(inputFrameHeightVarHookPath, 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
  ])

  assert.match(
    source,
    /const inputFrameClassName = isFullscreen\s+\? `pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-1 \$\{compactInputGap \? 'pt-1' : 'pt-4'\}`\s+: 'relative w-full shrink-0'/,
    'fullscreen should float the input frame with transparent top padding while docked stays full-width',
  )
  assert.match(
    source,
    /<div\s+ref=\{inputFrameRef\}\s+data-chat-input-frame=""\s+className=\{inputFrameClassName\}\s+style=\{inputFrameStyle\}/s,
    'fullscreen input frame should keep the data hook and move above the bottom dock',
  )
  assert.match(
    source,
    /<BrowserShellChatComposerFrame[\s\S]*?constrainWidth=\{isFullscreen\}/,
    'only fullscreen should center the shared input frame in a max-w-3xl column',
  )
  assert.match(
    source,
    /className=\{constrainWidth \? 'pointer-events-none relative mx-auto w-full max-w-3xl' : 'pointer-events-none relative w-full'\}/,
    'shared composer frame should preserve geometry without intercepting transparent areas',
  )
  assert.match(
    source,
    /data-chat-input-frame-drop-active=\{isDragOver \? 'true' : undefined\}[\s\S]*?className="pointer-events-none rounded-2xl transition-colors"/,
    'the frame drop zone should let transparent composer rows pass pointer input through',
  )
  assert.match(
    cssSource,
    /\.internal-chat-start-greeting \{[^}]*var\(--chat-start-greeting-bottom-inset,[^}]*grid-template-rows: minmax\(0, 1fr\) auto minmax\(0, 1fr\);[^}]*justify-items: center;[^}]*\}\s*\.internal-chat-start-greeting h1 \{[^}]*grid-row: 2;/,
    'the greeting should center in the space above the docked composer',
  )
  assert.doesNotMatch(inputFrameHeightVarSource, /--internal-chat-start-input-(top|translate-y)/)
  assert.match(
    inputFrameHeightVarSource,
    /resizeObserver\.observe\(inputFrame\)[\s\S]*resizeObserver\.observe\(surface\)/,
    'composer geometry should resync when the page surface itself resizes',
  )
  assert.doesNotMatch(
    source,
    /relative mx-auto w-full max-w-3xl shrink-0 px-3 py-3/,
    'docked chat must not inherit the old centered padded fullscreen wrapper',
  )
})

test('fullscreen composer backing stays anchored to the input card and covers through the footer', async () => {
  const [
    layoutSource,
    bootShellSource,
    cssSource,
    chatInputSource,
    inputFrameHeightVarSource,
  ] = await Promise.all([
    readFile(layoutPath, 'utf8'),
    readFile(chatBootShellPath, 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
    readFile(chatInputPath, 'utf8'),
    readFile(inputFrameHeightVarHookPath, 'utf8'),
  ])

  for (const source of [layoutSource, bootShellSource]) {
    assert.doesNotMatch(
      source,
      /data-chat-input-frame-underlay/,
      'fullscreen should not paint an opaque composer underlay over transcript content',
    )
  }

  assert.match(
    chatInputSource,
    /data-chat-input-shell-anchor=""[\s\S]*data-chat-input-backing=""[\s\S]*data-chat-input-shell=""/,
    'the backing should share an anchor with the input card instead of the variable-height activity stack',
  )
  assert.match(
    bootShellSource,
    /data-chat-input-shell-anchor=""[\s\S]*data-chat-input-backing=""[\s\S]*data-chat-input-shell=""/,
    'the prelaunch composer should use the same input-card backing anchor',
  )
  assert.doesNotMatch(
    cssSource,
    /\[data-chat-input-frame\]::before/,
    'the gradient origin must not track the variable-height input frame',
  )
  assert.match(
    cssSource,
    /\[data-browser-shell-chat-presentation='fullscreen'\] \[data-chat-input-backing\]\s*\{[^}]*top:\s*-16px;[^}]*bottom:\s*calc\(-1 \* var\(--chat-input-backing-bottom-extension, 0px\)\);[^}]*width:\s*calc\(100% \+ 1rem\);[^}]*max-width:\s*48rem;[^}]*linear-gradient\(to bottom, transparent 0, #fffefe 16px, #fffefe 100%\);/s,
    'fullscreen backing should keep its fade edge fixed immediately above the input card',
  )
  assert.match(
    inputFrameHeightVarSource,
    /syncChatInputFrameGeometry\(surface, inputFrame(?:, bottomInsetExtra)?\)/,
    'the hydrated composer should measure the distance from the input card through the frame footer',
  )
  assert.match(
    bootShellSource,
    /syncChatInputFrameGeometry\(surface, inputFrame(?:, bottomInsetExtra)?\)/,
    'the prelaunch composer should publish the same measured footer coverage',
  )
  assert.doesNotMatch(
    cssSource,
    /browser-shell-chat-composer-stack--with-branch[\s\S]*\[data-chat-input-backing\][\s\S]*bottom:\s*-29px/,
    'footer coverage should not depend on a hard-coded branch-row height',
  )
  assert.match(
    cssSource,
    /:root\.dark \[data-browser-shell-chat-presentation='fullscreen'\] \[data-chat-input-backing\],[\s\S]*:root\[data-theme='dark'\] \[data-browser-shell-chat-presentation='fullscreen'\] \[data-chat-input-backing\]\s*\{[^}]*linear-gradient\(to bottom, transparent 0, #000000 16px, #000000 100%\);/s,
    'fullscreen frame backing should match the dark page canvas',
  )
})

test('composer backing geometry covers the full rendered footer without moving its top edge', () => {
  assert.equal(
    getChatInputBackingBottomExtensionPx({ bottom: 900 }, { bottom: 863 }),
    37,
    'branch footer and frame padding should be covered to the frame bottom',
  )
  assert.equal(
    getChatInputBackingBottomExtensionPx({ bottom: 900.2 }, { bottom: 894 }),
    7,
    'fractional layout pixels should round outward so no transcript sliver remains',
  )
  assert.equal(
    getChatInputBackingBottomExtensionPx({ bottom: 900 }, { bottom: 901 }),
    0,
    'unexpected inverted geometry should never pull the backing upward',
  )
})

test('fullscreen chat dark mode uses a black canvas with the lighter composer surface', async () => {
  const [shellSource, helpersSource, cssSource] = await Promise.all([
    readFile(chatPageShellPath, 'utf8'),
    readFile(chatSurfaceHelpersPath, 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
  ])

  assert.match(
    shellSource,
    /className=\{`relative h-full w-full overflow-hidden bg-\[#fffefe\] dark:bg-\[#000000\]/,
    'ChatPageShell should use a black dark-mode canvas',
  )
  assert.match(
    helpersSource,
    /--chat-page-glow-primary-start-dark' as string\]: 'transparent'[\s\S]*--chat-page-glow-secondary-mid-dark' as string\]: 'transparent'/,
    'fullscreen chat should keep the profile accent for controls without painting dark-mode page glows',
  )
  assert.match(
    cssSource,
    /:root\.dark \[data-browser-shell-chat-presentation='fullscreen'\],[\s\S]*?--chat-input-bg:\s*rgba\(25, 25, 29, 0\.92\);[\s\S]*?--chat-input-border:\s*rgba\(255, 255, 255, 0\.12\);/,
    'fullscreen chat should use the same lighter dark composer surface as the start/composer view',
  )
})

test('chat surface fullscreen bottom dock bumps input and transcript instead of overlaying them', async () => {
  const source = await readFile(layoutPath, 'utf8')
  const transcriptSource = await readFile(scrollableTranscriptPath, 'utf8')

  assert.match(
    source,
    /bottomDock\?: React\.ReactNode/,
    'layout should expose a bottom dock slot for the integrated terminal',
  )
  assert.match(
    source,
    /const activeBottomDockHeight = isFullscreen && bottomDockOpen \? bottomDockHeight : 0/,
    'bottom dock height should only affect fullscreen layout while open',
  )
  assert.match(
    source,
    /bottomInsetExtra: activeBottomDockHeight/,
    'transcript bottom inset should include the terminal dock height',
  )
  assert.match(
    source,
    /const inputFrameStyle:[\s\S]*?isFullscreen[\s\S]*?bottom: activeBottomDockHeight,[\s\S]*?transition: bottomDockResizing \? 'none' : undefined/,
    'composer frame should move up by the terminal dock height',
  )
  assert.match(
    source,
    /rightDock\?: React\.ReactNode/,
    'layout should expose a right dock slot for fullscreen drawers',
  )
  assert.match(
    source,
    /rightDockWidth\?: number/,
    'right dock width should be a numeric layout value so it can be dragged',
  )
  assert.match(
    source,
    /onRightDockWidthChange\?: \(width: number\) => void/,
    'layout should expose a width-change callback for draggable right docks',
  )
  assert.match(
    source,
    /const activeRightDockWidthPx = isFullscreen && rightDockOpen/,
    'right dock width should reserve space only while fullscreen and open',
  )
  assert.match(
    source,
    /right: activeRightDockWidth/,
    'fullscreen chat content should resize away from the right dock',
  )
  assert.match(
    source,
    /bottom: activeBottomDockHeight/,
    'right dock should stop above the bottom terminal dock',
  )
  assert.match(
    source,
    /useDragHandle\(\{[\s\S]*axis: 'x'[\s\S]*direction: 'inverted'/,
    'dragging the right dock divider left should grow the diff drawer',
  )
  assert.match(
    source,
    /aria-label="Resize diff viewer"/,
    'right dock should render an accessible resize handle',
  )
  assert.match(
    source,
    /right: `calc\(\$\{activeRightDockWidth\} - 8px\)`/,
    'right dock resize hit target should be centered on the divider',
  )
  assert.match(
    source,
    /right: `calc\(\$\{activeRightDockWidth\} - 2px\)`/,
    'right dock visible resize affordance should be centered on the divider',
  )
  assert.match(
    source,
    /w-1 rounded-full bg-neutral-500\/40/,
    'right dock resize affordance should match the terminal divider thickness',
  )
  assert.match(
    source,
    /flushSync\(\(\) => onRightDockWidthChange\(nextWidth\)\)/,
    'diff drawer resize should update synchronously so the edge follows the pointer',
  )
  assert.match(
    source,
    /transition: isRightDockResizing \? 'none' : 'width 180ms cubic-bezier/,
    'right dock width should not animate while the user is dragging the resize handle',
  )
  assert.match(
    source,
    /useColResizeCursor\(isRightDockResizing \|\| isRightDockResizeHandleHovered\)/,
    'right dock resize should use the shared column-resize cursor behavior',
  )
  assert.match(
    transcriptSource,
    /showEmptyState[\s\S]*pb-\[var\(--chat-transcript-bottom-inset,6rem\)\]/,
    'empty-state placeholder should reserve the same bottom inset as the transcript',
  )
})

test('project diff drawer is a shared browser-cell right dock', async () => {
  const chatSurfaceSource = readChatPageSource('main.tsx')
  const splitCellSource = await readFile(splitCellPath, 'utf8')
  const diffDockSource = await readFile(diffDockPath, 'utf8')
  const drawerSource = await readFile(diffDrawerPath, 'utf8')

  assert.match(
    chatSurfaceSource,
    /bottomDock: canRenderTerminalDock \? \([\s\S]*<ProjectTerminalDock/,
    'terminal should continue to render through the bottom dock slot',
  )
  assert.doesNotMatch(
    chatSurfaceSource,
    /rightDock:\s*\([\s\S]*<ProjectGitDiffDrawer/,
    'chat surface should not own the project diff drawer',
  )
  assert.match(
    splitCellSource,
    /<ProjectGitDiffDockProvider[\s\S]*<ProjectGitDiffDockLayout>[\s\S]*<BrowserCellTopBar \/>[\s\S]*<BrowserCellContent \/>/,
    'browser cell should wrap the top bar and page surface in the shared project diff dock host',
  )
  assert.match(
    splitCellSource,
    /const tabExtras = React\.useSyncExternalStore\([\s\S]*browserShellTabExtrasStore\.getExtras\(leaf\.tabId\)[\s\S]*projectPath=\{attachedProjectPath\}/,
    'diff dock project context should come from the attached tab extras',
  )
  assert.match(
    diffDockSource,
    /\{ dockState, widthPx \} = useProjectGitDiffDockEntry\(storeKey, DEFAULT_PROJECT_GIT_DIFF_DRAWER_WIDTH_PX\)/,
    'shared project diff dock should own the dragged drawer width through the persistent per-tab store',
  )
  assert.match(
    diffDockSource,
    /right: activeDockWidth/,
    'shared project diff dock should resize hosted content away from the drawer',
  )
  assert.match(
    diffDockSource,
    /className="absolute right-0 top-0 z-40 overflow-hidden"/,
    'shared project diff dock should occupy the right side of the browser cell surface',
  )
  assert.match(
    diffDockSource,
    /aria-label="Resize diff viewer"/,
    'shared project diff dock should keep the accessible resize handle',
  )
  assert.match(
    drawerSource,
    /className="flex h-full w-full/,
    'project diff drawer should fill the reserved dock rather than positioning over the terminal',
  )
  assert.match(
    drawerSource,
    /initial=\{\{ x: '100%' \}\}[\s\S]*animate=\{\{ x: 0 \}\}[\s\S]*exit=\{\{ x: '100%' \}\}/,
    'project diff drawer should slide in and out from the right',
  )
})

test('chat surface layout receives composer content as a slot', async () => {
  const source = await readFile(layoutPath, 'utf8')

  assert.match(
    source,
    /inputContent: React\.ReactNode/,
    'composer state should live in a child slot rather than a parent-built ChatInput props bag',
  )
  assert.doesNotMatch(
    source,
    /inputProps: React\.ComponentProps/,
    'layout must not own ChatInput props because typing would rebuild the parent surface props',
  )
})

test('extension newtab project dropdown dismisses when focus moves outside it', async () => {
  const source = await readFile(newtabPagePath, 'utf8')

  assert.match(
    source,
    /const \{ activeMenu, cardRef, portalOwnerId, toggleMenu, closeMenu \} = useNewtabMenuState\(\)/,
    'extension newtab should centralize menu dismissal state',
  )
  assert.match(
    source,
    /<ProjectDropdown[\s\S]*onDismiss=\{closeMenu\}/,
    'extension newtab should pass the dismiss callback into the shared project dropdown',
  )
})

test('chat surface layout wires drag-over state into the drop-zone frame', async () => {
  const source = await readFile(layoutPath, 'utf8')

  assert.match(
    source,
    /isDragOver = false,/,
    'layout should destructure the drag-over prop before using it in the drop-zone class',
  )
  assert.match(
    source,
    /data-chat-input-frame-drop-active=\{isDragOver \? 'true' : undefined\}/,
    'drop-zone frame should expose drag-over state without drawing its own ring',
  )
  assert.doesNotMatch(source, /ring-2 ring-inset ring-blue-400/)
})

test('fullscreen chat uses a compact project strip alongside the composer', async () => {
  const [css, chatSurfaceSource] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readFile(chatSurfacePath, 'utf8'),
  ])

  assert.match(
    chatSurfaceSource,
    /className="newtab-controls chat-input-project-strip">\s*<ChatBranchDropdown/,
    'the branch dropdown belongs in the shared project strip',
  )
  assert.doesNotMatch(
    css,
    /\.browser-shell-chat-composer-stack::(?:before|after)/,
    'the fullscreen input frame owns the opaque backing instead of a partial composer-stack pseudo element',
  )

  assert.match(
    css,
    /\.chat-input-project-strip\.newtab-controls\s*\{[^}]*margin: 0 var\(--chat-project-strip-inset, 22px\) -12px;[^}]*padding: 6px 10px 18px;/,
    'fullscreen branch row should not push the chat input border too far up the transcript',
  )
})

test('branch picker stays above queued composer messages', async () => {
  const [css, chatInputSource] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readFile(chatInputPath, 'utf8'),
  ])

  const branchLayer = css.match(
    /\.browser-shell-chat-branch\s*\{[^}]*z-index:\s*(\d+);/s,
  )?.[1]
  const queuedMessagesLayer = chatInputSource.match(
    /data-chat-above-composer-stack=""[\s\S]*?className="[^"]*z-(\d+)/,
  )?.[1]

  assert.ok(branchLayer, 'branch row should define a stacking layer')
  assert.ok(queuedMessagesLayer, 'queued messages should define a stacking layer')
  assert.ok(
    Number(branchLayer) > Number(queuedMessagesLayer),
    'branch menu stacking context should stay above queued messages',
  )
})

test('composer activity and queued messages share one above-composer stack', async () => {
  const [chatSurfaceSource, chatInputSource, internalChatSource] = await Promise.all([
    readFile(chatSurfacePath, 'utf8'),
    readFile(chatInputPath, 'utf8'),
    readChatPageSource('use-chat-composer.tsx', 'main.tsx'),
  ])

  assert.match(
    chatSurfaceSource,
    /<ChatInput[\s\S]*activityContent=\{controller\.activityContent\}/,
    'composer activity should be delegated to the ChatInput-owned overlay stack',
  )
  assert.doesNotMatch(
    chatSurfaceSource,
    /\{controller\.activityContent\}\s*<ChatInput/,
    'composer activity should not remain a separate sibling above ChatInput',
  )
  assert.match(
    chatInputSource,
    /data-chat-above-composer-stack=""[\s\S]*data-chat-composer-activity=""[\s\S]*\{queuedMessagesPanel\}/,
    'activity and queued messages should render in the same ordered above-composer stack',
  )
  assert.doesNotMatch(
    chatInputSource,
    /data-chat-above-composer-stack=""[\s\S]{0,160}absolute bottom-full/,
    'the shared stack should reserve height instead of covering preceding composer activity',
  )
  assert.match(
    internalChatSource,
    /activityContent: planProgressState\.activePlan\s*\? <PlanProgressActivity[^>]*\/>\s*: null/,
    'the page should pass null when there is no active plan',
  )
})

test('fullscreen chat branch shortcut copies the branch and bumps the toast', async () => {
  const [providersSource, branchSource, chatSurfaceSource, css] = await Promise.all([
    readFile(providersPath, 'utf8'),
    readFile(chatBranchDropdownPath, 'utf8'),
    readFile(chatSurfacePath, 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
  ])

  assert.match(providersSource, /import \{ Toaster \} from 'sonner'/)
  assert.match(
    providersSource,
    /<Toaster[\s\S]*?className="browser-shell-toast-host"[\s\S]*?position="bottom-right"[\s\S]*?offset=\{24\}/,
    'Radius should mount a Sonner toaster at the page bottom-right',
  )
  assert.match(
    branchSource,
    /useBrowserShortcut\('chat\.copy-branch', handleCopyCurrentBranch\)/,
    'branch dropdown should own the chat-page copy-branch shortcut',
  )
  assert.match(
    branchSource,
    /projectGitClient\.status\(\{ projectPath \}\)/,
    'copy branch should refresh status when the current branch has not loaded yet',
  )
  assert.match(
    branchSource,
    /window\.browserShell\.writeClipboardText\(branchName\)/,
    'copy branch should use the host clipboard bridge',
  )
  assert.match(branchSource, /import \{ toast \} from 'sonner'/)
  assert.match(branchSource, /const BRANCH_COPY_TOAST_ID = 'browser-shell-chat-copy-branch'/)
  assert.match(branchSource, /toast\.custom\(/)
  assert.match(branchSource, /id: BRANCH_COPY_TOAST_ID/)
  assert.match(branchSource, /position: 'bottom-right'/)
  assert.match(branchSource, /unstyled: true/)
  assert.match(branchSource, /let branchCopyToastOwnerKey: string \| number \| null = null/)
  assert.match(branchSource, /function dismissBranchCopiedToast\(ownerKey: string \| number\): void/)
  assert.match(branchSource, /if \(branchCopyToastOwnerKey !== ownerKey\) return/)
  assert.match(branchSource, /toast\.dismiss\(BRANCH_COPY_TOAST_ID\)/)
  assert.match(branchSource, /const copyToastOwnerKeyRef = React\.useRef<string \| number \| null>\(copyToastOwnerKey\)/)
  assert.match(branchSource, /copyToastOwnerKeyRef\.current = copyToastOwnerKey/)
  assert.match(
    branchSource,
    /React\.useEffect\(\(\) => \{[\s\S]*copyToastOwnerKeyRef\.current = copyToastOwnerKey[\s\S]*return \(\) => \{[\s\S]*copyToastOwnerKeyRef\.current = null[\s\S]*dismissBranchCopiedToast\(copyToastOwnerKey\)/,
  )
  assert.match(
    branchSource,
    /const shouldCopyBranch = Boolean\(branchName\) && copyToastOwnerKeyRef\.current === copyToastOwnerKey[\s\S]*const didCopy = await window\.browserShell\.writeClipboardText\(branchName\)[\s\S]*const shouldShowToast = didCopy && copyToastOwnerKeyRef\.current === copyToastOwnerKey/,
    'in-flight branch copy work should not show a toast after its tab context changes',
  )
  assert.match(branchSource, /showBranchCopiedToast\(branchName, copyToastOwnerKey\)/)
  assert.match(
    branchSource,
    /const emphasis = branchCopyToastVisible \? branchCopyToastEmphasis \+ 1 : 0/,
    'visible toasts should update and emphasize the existing toast instead of stacking',
  )
  assert.match(branchSource, /<output className=\{copyToastClassName\} data-toast=""/)
  assert.match(branchSource, /browser-shell-chat-branch-copy-toast--bump-even/)
  assert.match(branchSource, /browser-shell-chat-branch-copy-toast--bump-odd/)
  assert.match(chatSurfaceSource, /branchCopyToastContextKey\?: string \| number \| null/)
  assert.match(readChatPageSource('use-chat-composer.tsx'), /branchCopyToastContextKey: snapshot\?\.conversation\?\.browserTabId \?\? resolvedChatId \?\? 'new-chat'/)
  assert.match(chatSurfaceSource, /copyToastContextKey=\{controller\.branchCopyToastContextKey\}/)

  assert.doesNotMatch(css, /\.browser-shell-chat-branch-copy-toast-region/)
  assert.match(css, /\.browser-shell-toast-host\s*\{[^}]*z-index:\s*120;/s)
  assert.match(css, /\.browser-shell-chat-branch-copy-toast-wrapper\s*\{[^}]*width:\s*min\(420px, calc\(100vw - 32px\)\);/s)
  assert.match(css, /\.browser-shell-chat-branch-copy-toast-branch\s*\{[^}]*font-size:\s*13px;[^}]*line-height:\s*18px;/s)
  assert.match(css, /\.browser-shell-chat-branch-copy-toast-message\s*\{[^}]*font-size:\s*13px;[^}]*line-height:\s*18px;/s)
  assert.match(css, /\.browser-shell-chat-branch-copy-toast\s*\{[^}]*transform-origin:\s*center center;/s)
  assert.match(css, /\.browser-shell-chat-branch-copy-toast\s*\{[^}]*browserShellChatBranchCopyToastIn 110ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/s)
  assert.match(css, /\.browser-shell-chat-branch-copy-toast--bump-even\s*\{[^}]*browserShellChatBranchCopyToastBumpEven 290ms cubic-bezier\(0\.18, 0\.9, 0\.22, 1\)/s)
  assert.match(css, /\.browser-shell-chat-branch-copy-toast--bump-odd\s*\{[^}]*browserShellChatBranchCopyToastBumpOdd 290ms cubic-bezier\(0\.18, 0\.9, 0\.22, 1\)/s)
  assert.doesNotMatch(css, /\.browser-shell-chat-branch-copy-toast--bump-even::before/)
  assert.doesNotMatch(css, /\.browser-shell-chat-branch-copy-toast--bump-odd::before/)
  assert.match(css, /@keyframes browserShellChatBranchCopyToastBumpEven[\s\S]*40%\s*\{[\s\S]*transform:\s*scale3d\(1\.018, 1\.018, 1\);[\s\S]*74%\s*\{[\s\S]*transform:\s*scale3d\(1\.006, 1\.006, 1\);/s)
  assert.match(css, /@keyframes browserShellChatBranchCopyToastBumpOdd[\s\S]*40%\s*\{[\s\S]*transform:\s*scale3d\(1\.018, 1\.018, 1\);[\s\S]*74%\s*\{[\s\S]*transform:\s*scale3d\(1\.006, 1\.006, 1\);/s)
})

test('fullscreen chat input drop animation releases its composited transform after landing', async () => {
  const [css, newtabSource] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readFile(newtabPagePath, 'utf8'),
  ])

  assert.match(
    css,
    /:root\[data-chat-input-drop-animation='true'\]\s+\[data-browser-shell-chat-presentation='fullscreen'\]\s+\[data-chat-input-frame\]\s*\{\s*animation:\s*browserShellChatInputDropIn 520ms cubic-bezier\(0\.22, 1, 0\.36, 1\) backwards;\s*\}/,
    'drop-in animation should only run while the start-chat transition root flag is present',
  )
  assert.doesNotMatch(
    css,
    /:root\[data-chat-input-drop-animation='true'\]\s+\[data-browser-shell-chat-presentation='fullscreen'\]\s+\[data-chat-input-frame\]\s*\{[^}]*will-change:/s,
    'chat input frame should not keep will-change after the animation, because that leaves text looking softer',
  )
  assert.match(
    css,
    /@keyframes browserShellChatInputDropIn[\s\S]*100%\s*\{[^}]*transform:\s*none;[^}]*\}/,
    'the final keyframe should release the transform instead of landing on translateY(0) scale(1)',
  )
  assert.doesNotMatch(
    css,
    /@keyframes browserShellChatInputDropIn\s*\{[^@]*scale\(/s,
    'drop-in animation should not scale the composer because it makes the input look larger right after send',
  )
  assert.match(
    newtabSource,
    /document\.documentElement\.setAttribute\('data-chat-input-drop-animation', 'true'\)/,
    'extension-owned newtab should still arm the fullscreen chat composer drop animation before first submit',
  )
  assert.match(
    newtabSource,
    /--browser-shell-chat-input-drop-distance/,
    'newtab should pass the measured start composer distance to the fullscreen chat composer',
  )
  assert.doesNotMatch(css, /startChatLogoExit/)
})

test('browser shell has no host start-chat composer surface', async () => {
  const [cellContentSource, css] = await Promise.all([
    readFile(join(import.meta.dirname, '../../src/renderer/features/shell/components/browser-cell-content.tsx'), 'utf8'),
    readFile(browserShellCssPath, 'utf8'),
  ])

  assert.doesNotMatch(cellContentSource, /StartChatSplitSurface/)
  assert.doesNotMatch(cellContentSource, /browser-chat-split-surface-layer/)
  assert.doesNotMatch(css, /\.browser-chat-split-surface-layer\[data-surface='start-chat'\]/)
})

test('internal start-chat permissions menu stacks above project controls without hiding branch controls', async () => {
  const [css, chatPageSource, permissionSelectorSource] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readChatPageSource('use-chat-composer.tsx', 'use-chat-project.tsx', 'use-chat-model-controls.ts'),
    readFile(permissionSelectorPath, 'utf8'),
  ])

  assert.doesNotMatch(
    chatPageSource,
    /permissionDropdownOpen|data-permission-menu-open/,
    'internal start-chat should not hide the project controls just because the permissions menu is open',
  )
  assert.match(
    chatPageSource,
    /const startComposerProjectControls = shouldRenderStartComposerControls \? \(/,
    'the internal chat start surface should keep the project picker alongside the composer',
  )
  assert.match(
    chatPageSource,
    /className="newtab-controls chat-input-project-strip"[\s\S]*<ProjectGitBranchMenuPortal/,
    'branch controls should stay mounted while the start composer controls are visible',
  )
  assert.match(
    css,
    /\.newtab-controls\s*\{[^}]*z-index:\s*0;/s,
    'the project control row should not create a stacking layer above portalled menus',
  )
  assert.match(
    css,
    /\.newtab-bottom-control\s*\{[^}]*pointer-events:\s*auto;/s,
    'project and branch triggers should remain clickable inside the pass-through composer frame',
  )
  assert.match(
    css,
    /\.newtab-bottom-control:hover,\s*\.newtab-bottom-control\[aria-expanded='true'\]\s*\{[^}]*background:\s*var\(--newtab-control-hover-bg\);/s,
    'open project and branch triggers should retain the same background as their hover state',
  )
  assert.match(
    css,
    /\.newtab-project-control:hover,\s*\.newtab-project-control\[aria-expanded='true'\]\s*\{[^}]*background:\s*var\(--newtab-control-hover-bg\);/s,
    'the project trigger-specific hover rule should also remain active while its menu is open',
  )
  assert.match(permissionSelectorSource, /import \{ createPortal \} from 'react-dom'/)
  assert.match(permissionSelectorSource, /createPortal\(/)
  assert.match(permissionSelectorSource, /document\.body/)
  assert.match(permissionSelectorSource, /data-chat-permission-menu/)
  assert.match(permissionSelectorSource, /PERMISSION_SELECTOR_DROPDOWN_Z_INDEX = 50/)
  assert.doesNotMatch(
    css,
    /\.newtab-controls\[data-permission-menu-open='true'\]/,
    'the project controls should not disappear when the permissions menu opens',
  )
})

test('narrow chat composers preserve the permission reveal without covering send', async () => {
  const inputSource = await readFile(chatInputPath, 'utf8')
  assert.match(
    inputSource,
    /<div className="min-w-0 shrink">\s*<ModelSelector/,
    'the model control should absorb toolbar width pressure instead of overflowing into send',
  )
  assert.match(
    inputSource,
    /revealTextOnHover=\{permissionFeature\.revealTextOnHover\}/,
    'the permission label should retain its hover reveal at abbreviated model widths',
  )
  assert.doesNotMatch(
    inputSource,
    /revealTextOnHover=\{permissionFeature\.revealTextOnHover &&/,
    'the permission reveal should not be disabled by a coarse composer-width breakpoint',
  )
})

test('branch pickers cap and reveal long branch names with matching tooltips', async () => {
  const [
    css,
    chatPageSource,
    newtabSource,
    branchDropdownSource,
    branchMenuSource,
    nativeTooltipSource,
  ] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readChatPageSource('use-chat-composer.tsx', 'use-chat-project.tsx', 'use-chat-model-controls.ts'),
    readFile(newtabPagePath, 'utf8'),
    readFile(chatBranchDropdownPath, 'utf8'),
    readFile(projectGitBranchMenuPath, 'utf8'),
    readFile(nativeTooltipPath, 'utf8'),
  ])

  assert.match(
    chatPageSource,
    /className="newtab-bottom-control newtab-branch-control"/,
    'the internal chat start composer should opt its branch trigger into the width cap',
  )
  assert.match(
    newtabSource,
    /className="newtab-bottom-control newtab-branch-control"/,
    'the newtab composer should opt its branch trigger into the width cap',
  )
  assert.match(
    css,
    /\.newtab-branch-control\s*\{[^}]*max-width:\s*min\(220px, 100%\);/s,
    'long branch names should not stretch the picker beyond the shared chat branch width',
  )
  assert.match(
    css,
    /\.browser-shell-chat-branch-trigger\s*\{[^}]*max-width:\s*min\(220px, 100%\);/s,
    'the shared chat branch trigger should use the same tighter width cap',
  )
  assert.match(
    css,
    /\.newtab-bottom-control > span\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s,
    'capped branch names should render with an ellipsis',
  )
  assert.match(
    chatPageSource,
    /<Tooltip\s+fullWidth\s+title=\{branchTriggerLabel\}[\s\S]*?anchorRef=\{branchTriggerRef\}[\s\S]*?placement="above"[\s\S]*?wrapLongTitle[\s\S]*?ref=\{branchTriggerRef\}[\s\S]*?className="newtab-bottom-control newtab-branch-control"/,
    'the internal start-chat branch trigger should reveal its full label above the control',
  )
  assert.match(
    newtabSource,
    /<Tooltip\s+fullWidth\s+title=\{branchTriggerLabel\}[\s\S]*?anchorRef=\{branchTriggerRef\}[\s\S]*?placement="above"[\s\S]*?wrapLongTitle[\s\S]*?ref=\{branchTriggerRef\}[\s\S]*?className="newtab-bottom-control newtab-branch-control"/,
    'the newtab branch trigger should reveal its full label above the control',
  )
  assert.match(
    branchDropdownSource,
    /const branchTriggerRef = React\.useRef<HTMLButtonElement \| null>\(null\)[\s\S]*?<Tooltip\s+fullWidth\s+title=\{triggerLabel\}[\s\S]*?anchorRef=\{branchTriggerRef\}[\s\S]*?placement="above"[\s\S]*?wrapLongTitle[\s\S]*?ref=\{branchTriggerRef\}[\s\S]*?className="browser-shell-chat-branch-trigger"/,
    'the shared chat branch trigger should use the same full-name tooltip',
  )
  assert.match(
    branchMenuSource,
    /<Tooltip[\s\S]*?key=\{branch\.name\}[\s\S]*?title=\{branch\.name\}[\s\S]*?placement="above"[\s\S]*?fullWidth[\s\S]*?wrapLongTitle[\s\S]*?wrapperRole="none"[\s\S]*?role="menuitemradio"/,
    'every branch row in the popup should reveal the full branch name above the row',
  )
  assert.match(
    nativeTooltipSource,
    /anchorRef\?: React\.RefObject<HTMLElement \| null>[\s\S]*if \(document\.documentElement\.dataset\.page\) return false[\s\S]*const node = anchorRef\?\.current \?\? wrapperRef\.current[\s\S]*const centerX = rect\.left \+ rect\.width \/ 2[\s\S]*maxWidth: wrapLongTitle \? centeredMaxWidth : undefined[\s\S]*maxWidth:\s*wrapLongTitle \? fallbackTooltip\.maxWidth : 280[\s\S]*whiteSpace:\s*wrapLongTitle \? 'normal' : 'nowrap'[\s\S]*overflowWrap:\s*wrapLongTitle \? 'anywhere' : undefined/,
    'long branch tooltip text should stay inside its fallback bubble and remain fully readable',
  )
})

test('branch popup keeps a compact scrollable height', async () => {
  const [css, portalSource] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readFile(projectGitBranchMenuPortalPath, 'utf8'),
  ])

  assert.match(
    portalSource,
    /const DROPDOWN_MAX_HEIGHT = 280[\s\S]*const maxHeight = Math\.max\(72, Math\.min\(DROPDOWN_MAX_HEIGHT, availableHeight\)\)[\s\S]*maxHeight,/,
    'the portalled branch popup should not grow to all available viewport space',
  )
  assert.match(
    css,
    /\.newtab-branch-menu\s*\{[^}]*max-height:\s*280px;/s,
    'the internal-page branch popup should stay compact',
  )
  assert.match(
    css,
    /\.browser-shell-chat-branch-menu\s*\{[^}]*max-height:\s*280px;/s,
    'the shared chat branch popup should use the same compact cap',
  )
  assert.match(
    css,
    /\.browser-shell-chat-branch-list\s*\{[^}]*max-height:\s*168px;/s,
    'the shared branch list should scroll within the compact popup',
  )
})

test('internal start-chat composer opens provider menu downward and model menu upward', async () => {
  const chatPageSource = readChatPageSource(
    'use-chat-history.ts', 'use-chat-submission.ts', 'main.tsx',
    'use-chat-composer.tsx',
  )

  assert.match(
    chatPageSource,
    /function startComposerDropdownController\(controller: PageComposerController\): PageComposerController \{[\s\S]*providers: controller\.providers[\s\S]*openDirection: 'down' as const[\s\S]*models: controller\.models[\s\S]*openDirection: 'up' as const/s,
    'the pre-message start composer should keep provider menus downward while opening the model menu upward',
  )
  assert.match(
    chatPageSource,
    /\? startComposerDropdownController\(composerController\)\s+: composerController/,
    'only the start composer should receive the downward menu-direction override',
  )
})

test('first fullscreen chat message gets a single page-spanning rise and fade', async () => {
  const [css, transcriptSource] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readFile(scrollableTranscriptPath, 'utf8'),
  ])

  assert.match(
    transcriptSource,
    /firstUserMessageEntranceKeyRef = React\.useRef<string \| null>\(null\)/,
    'transcript should keep the first-message animation hook stable across immediate re-renders',
  )
  assert.match(
    transcriptSource,
    /sessionLifecycle\?\.phase === 'preflighting'[\s\S]*sessionLifecycle\?\.phase === 'submitted'[\s\S]*sessionLifecycle\?\.phase === 'streaming'[\s\S]*isAwaitingAgentEvent[\s\S]*isStreaming/,
    'transcript should only animate the first message during the live submit/streaming transition',
  )
  assert.match(
    transcriptSource,
    /shouldAnimateFirstUserMessageEntrance[\s\S]*prevUserMessageCountRef\.current === 0[\s\S]*userMessageEntries\.length === 1[\s\S]*firstUserMessageEntranceKeyRef\.current === null[\s\S]*firstUserMessageEntranceKeyRef\.current = userMessageEntries\[0\]\.key/,
    'transcript should detect the live first user message transition and remember its key',
  )
  assert.match(
    await readFile(join(scrollableTranscriptPath, '../ChatTranscriptTurn.tsx'), 'utf8'),
    /data-first-user-message-entrance=\{animateUserMessageEntrance \? '' : undefined\}/,
    'first user message should expose a scoped data hook for the entrance animation',
  )
  assert.match(
    css,
    /\[data-first-user-message-entrance\]\s*\{[^}]*animation:\s*browserShellFirstUserMessageEnter var\(--internal-chat-start-motion-duration, var\(--interaction-duration\)\)\s*var\(--internal-chat-start-motion-easing, cubic-bezier\(0\.22, 1, 0\.36, 1\)\) backwards;[^}]*\}/s,
    'the message should share the page-transition timing without a delayed second fade',
  )
  assert.match(css, /--internal-chat-start-motion-duration:\s*var\(--interaction-duration, 80ms\)/)
  assert.match(css, /--chat-composer-bottom-motion-duration:\s*180ms/)
  assert.match(
    css,
    /@keyframes browserShellFirstUserMessageEnter\s*\{[^@]*translate3d\(0, var\(--chat-first-message-entrance-offset-y, 0px\), 0\)/s,
    'the single bubble frame should travel the measured full distance from the composer',
  )
})

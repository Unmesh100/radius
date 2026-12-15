import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  buildStartChatCommandUrl,
  isNewtabCommandNavigationUrl,
  parseNewtabAttachProjectCommandUrl,
  parseNewtabSetDefaultBrowserCommandUrl,
  parseNewtabStartChatHtmlContentFromHashUrl,
  parseNewtabStartChatHashCommandUrl,
  parseNewtabStartChatCommandUrl,
  parseNewtabStartChatRuntimeFromHashUrl,
  sendNewtabAttachProject,
  sendNewtabDefaultBrowserStatusRequest,
  sendNewtabOpenUrl,
  sendNewtabOpenUrlInSplit,
  sendNewtabSetDefaultBrowser,
  sendNewtabStartChat,
} from '../../src/shared/internal-pages/newtab-commands.ts'
import { buildRadiusCoreExtensionSurfaceUrl } from '../../src/shared/radius-core-surfaces'

const commandHandlersPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/internal-pages/newtab-command-handlers.ts',
)
const tabsContextPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/context/tabs-context.tsx',
)
const contentViewRuntimePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/hooks/use-contentview-runtime.ts',
)
const activeContentViewCommandServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-active-contentview-command-service.ts',
)
const internalPageCommandSubscriptionServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-internal-page-command-subscription-service.ts',
)
const newtabCommandServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-newtab-command-service.ts',
)
const tabSplitServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-tab-split-service.ts',
)
const contentViewControlsPath = join(
  import.meta.dirname,
  '../../src/renderer/features/contentview/hooks/use-web-contents-browser-controls.ts',
)
const newtabPagePath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/newtab/NewTab.tsx',
)
const chatComposerPath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/chat/use-chat-composer.tsx',
)
const newtabHostBridgePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/internal-pages/newtab-host-bridge.ts',
)
const newtabStartChatSubscriptionPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-chat-tab-routing-service.ts',
)
const newtabAttachmentServicePath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-newtab-attachment-service.ts',
)
const chatTabRoutingPath = join(
  import.meta.dirname,
  '../../src/renderer/features/tabs/runtime/renderer-chat-tab-routing-service.ts',
)
const chatHostPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/host/browser-shell-chat-host.tsx',
)
const chatSendPath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/chat/use-chat-submission.ts',
)
const mainIndexPath = join(
  import.meta.dirname,
  '../../src/main/index.ts',
)
const mainImageAttachmentsPath = join(
  import.meta.dirname,
  '../../src/main/lib/chat/image-attachments.ts',
)
const browserShellStylesPath = join(
  import.meta.dirname,
  '../../src/renderer/shared/styles/browser-shell.css',
)

test('project directory picker allows creating a folder on macOS', async () => {
  const mainIndexSource = await readFile(mainIndexPath, 'utf8')
  const pickerHandler = mainIndexSource.match(
    /ipcMain\.handle\(\s*CHAT_PICK_PROJECT_DIRECTORY_CHANNEL,[\s\S]*?ipcMain\.handle\(\s*CHAT_PICK_FILES_CHANNEL,/,
  )?.[0]

  assert.ok(pickerHandler, 'project directory picker handler should exist')
  assert.match(pickerHandler, /pickProjectDirectory\(event\.sender\)/)
  const pickerSource = await readFile(join(import.meta.dirname, '../../src/main/features/workspaces/add-project-ipc.ts'), 'utf8')
  assert.match(pickerSource, /function pickProjectDirectory\([\s\S]*?properties: \['openDirectory', 'createDirectory'\]/)
  assert.match(
    pickerSource,
    /window \? await dialog\.showOpenDialog\(window, options\) : await dialog\.showOpenDialog\(options\)/,
    'both forms of the project picker use the same folder creation options',
  )
})

function setTestWindow(windowValue: unknown): void {
  ;(globalThis as { window?: unknown }).window = windowValue
}

function restoreTestWindow(previousWindow: unknown): void {
  if (previousWindow === undefined) {
    delete (globalThis as { window?: unknown }).window
  } else {
    setTestWindow(previousWindow)
  }
}

function newtabPageInfo(allowedPageChannels: string[]) {
  return {
    allowedEmbedderChannels: [],
    allowedPageChannels,
    params: {},
    path: '/',
    pattern: '/',
    query: {},
    scheme: 'radius',
    url: 'radius://newtab/',
  }
}

test('newtab start-chat parser extracts the prompt from routed and legacy command URLs', () => {
  const routedUrl = 'radius://chat/?startChat=1&prompt=hello%20browser%20shell'
  const legacyNewtabUrl = 'radius://newtab/?startChat=1&prompt=hello%20browser%20shell'
  const legacyUrl = 'radius://newtab/start-chat?prompt=hello%20browser%20shell'
  const extensionUrl = buildRadiusCoreExtensionSurfaceUrl('chat', {
    query: { startChat: '1', prompt: 'hello browser shell' },
  })
  assert.equal(parseNewtabStartChatCommandUrl(routedUrl), 'hello browser shell')
  assert.equal(parseNewtabStartChatCommandUrl(legacyNewtabUrl), 'hello browser shell')
  assert.equal(parseNewtabStartChatCommandUrl(legacyUrl), 'hello browser shell')
  assert.equal(parseNewtabStartChatCommandUrl(extensionUrl ?? undefined), 'hello browser shell')
  assert.equal(
    parseNewtabStartChatCommandUrl('radius://chat/?startChat=1&prompt=old%20scheme'),
    'old scheme',
  )
})

test('newtab start-chat command URL builder escapes the prompt', () => {
  assert.equal(
    buildStartChatCommandUrl('hello browser shell'),
    'radius://chat/?startChat=1&prompt=hello+browser+shell',
  )
})

test('newtab start-chat parser ignores unrelated URLs', () => {
  assert.equal(parseNewtabStartChatCommandUrl('radius://chat/other?prompt=x'), null)
  assert.equal(parseNewtabStartChatCommandUrl('radius://newtab/other?prompt=x'), null)
  assert.equal(parseNewtabStartChatCommandUrl('https://example.com'), null)
})

test('newtab command navigation classifier covers executable query and hash routes', () => {
  assert.equal(
    isNewtabCommandNavigationUrl('radius://chat/?startChat=1&prompt=hello'),
    true,
  )
  assert.equal(
    isNewtabCommandNavigationUrl(
      'radius://chat/#start-chat-123?prompt=hello&provider=codex-bridge&model=codex-bridge%2Fgpt-5.5&permissionMode=bypass',
    ),
    true,
  )
  assert.equal(
    isNewtabCommandNavigationUrl('radius://chat/#select-recent-project-123?path=%2Ftmp&label=tmp'),
    true,
  )
  assert.equal(isNewtabCommandNavigationUrl('radius://chat/'), false)
  assert.equal(isNewtabCommandNavigationUrl('radius://chat/?id=chat-1'), false)
  assert.equal(isNewtabCommandNavigationUrl('https://example.com/#start-chat-123?prompt=x'), false)
})

test('newtab start-chat hash parser extracts the prompt from same-page fallback URLs', () => {
  const url = 'radius://chat/#start-chat-123?prompt=hello%20fallback&htmlContent=%3Cp%3Ehello%20fallback%3C%2Fp%3E'
  const extensionUrl = buildRadiusCoreExtensionSurfaceUrl('chat', {
    hash: 'start-chat-123?prompt=hello%20fallback&htmlContent=%3Cp%3Ehello%20fallback%3C%2Fp%3E',
  })
  assert.equal(parseNewtabStartChatHashCommandUrl(url), 'hello fallback')
  assert.equal(parseNewtabStartChatHashCommandUrl(extensionUrl ?? undefined), 'hello fallback')
  assert.equal(parseNewtabStartChatHtmlContentFromHashUrl(url), '<p>hello fallback</p>')
  assert.equal(parseNewtabStartChatHtmlContentFromHashUrl(extensionUrl ?? undefined), '<p>hello fallback</p>')
  assert.equal(parseNewtabStartChatHashCommandUrl('radius://newtab/#start-chat-123?prompt=legacy'), 'legacy')
  assert.equal(parseNewtabStartChatHashCommandUrl('radius://chat/#start-chat-123?prompt=old'), 'old')
  assert.equal(parseNewtabStartChatHashCommandUrl('radius://newtab/#attach-project-123'), null)
  assert.equal(parseNewtabStartChatHashCommandUrl('https://example.com/#start-chat-123?prompt=x'), null)
})

test('newtab attach-project sends one request id through the typed bridge only', () => {
  const posted: Array<{ channel: string; payload: unknown }> = []
  sendNewtabAttachProject((channel, payload) => posted.push({ channel, payload }))

  assert.equal(posted.length, 1)
  assert.equal(posted[0].channel, 'newtab:attach-project')
  const payload = posted[0].payload as { requestId?: string }
  assert.match(payload.requestId ?? '', /^\d+-[a-z0-9]+$/)
  assert.deepEqual(parseNewtabAttachProjectCommandUrl('radius://chat/#attach-project-123'), {})
})

test('newtab URL fallbacks are classified but never executed by the host', async () => {
  const commandHandlerSource = await readFile(commandHandlersPath, 'utf8')

  assert.match(commandHandlerSource, /isNewtabCommandNavigationUrl\(rawUrl\)/)
  assert.match(
    commandHandlerSource,
    /Never turn a URL into an internal-page command/,
  )
  assert.doesNotMatch(commandHandlerSource, /parseNewtabAttachProjectCommandUrl\(rawUrl\)/)
})

test('newtab open-url commands never write a navigable command URL', () => {
  const posted: Array<{ channel: string; payload: unknown }> = []
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  let hash = ''

  setTestWindow({
    contentViewPage: {
      info: newtabPageInfo(['newtab:open-url', 'newtab:open-url-in-split']),
    },
    location: {
      set hash(next: string) {
        hash = next
      },
      get hash() {
        return hash
      },
    },
  })

  try {
    sendNewtabOpenUrl((channel, payload) => posted.push({ channel, payload }), 'radius://terminal/')
    sendNewtabOpenUrlInSplit((channel, payload) => posted.push({ channel, payload }), 'radius://terminal/')
  } finally {
    restoreTestWindow(previousWindow)
  }

  assert.deepEqual(posted, [
    {
      channel: 'newtab:open-url',
      payload: { url: 'radius://terminal/', fullscreen: true },
    },
    {
      channel: 'newtab:open-url-in-split',
      payload: { url: 'radius://terminal/' },
    },
  ])
  assert.equal(hash, '')
})

test('newtab split open-url never falls back to a navigable command URL', () => {
  const posted: Array<{ channel: string; payload: unknown }> = []
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  let hash = ''
  const url = 'radius://terminal/?scopeId=scope-1&terminalInstanceId=term-1'

  setTestWindow({
    contentViewPage: {
      info: newtabPageInfo([]),
    },
    location: {
      set hash(next: string) {
        hash = next
      },
      get hash() {
        return hash
      },
    },
  })

  try {
    sendNewtabOpenUrlInSplit((channel, payload) => posted.push({ channel, payload }), url)
  } finally {
    restoreTestWindow(previousWindow)
  }

  assert.deepEqual(posted, [
    {
      channel: 'newtab:open-url-in-split',
      payload: { url },
    },
  ])
  assert.equal(hash, '')
})

test('newtab start-chat hash parser carries runtime settings', () => {
  const url = [
    'radius://chat/#start-chat-123?prompt=hello',
    'provider=pi',
    'model=openai-codex%2Fgpt-5.5',
    'intelligenceLevel=xhigh',
    'speed=fast',
    'permissionMode=ask',
    'chatMode=plan',
  ].join('&')
  assert.deepEqual(parseNewtabStartChatRuntimeFromHashUrl(url), {
    provider: 'pi',
    model: 'openai-codex/gpt-5.5',
    intelligenceLevel: 'xhigh',
    speed: 'fast',
    permissionMode: 'ask',
    chatMode: 'plan',
  })
})

test('newtab start-chat posts through the typed bridge without writing a command URL', () => {
  const posted: Array<{ channel: string; payload: unknown }> = []
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  let hash = ''
  let replaced = false

  setTestWindow({
    location: {
      set hash(next: string) {
        hash = next
      },
      get hash() {
        return hash
      },
      replace: () => {
        replaced = true
      },
    },
  })

  try {
    sendNewtabStartChat((channel, payload) => posted.push({ channel, payload }), 'hello', {
      provider: 'pi',
      model: 'openai-codex/gpt-5.5',
      intelligenceLevel: 'xhigh',
      speed: 'fast',
      permissionMode: 'ask',
      chatMode: 'plan',
    })
  } finally {
    restoreTestWindow(previousWindow)
  }

  assert.deepEqual(posted, [
    {
      channel: 'newtab:start-chat',
      payload: {
        prompt: 'hello',
        runtime: {
          provider: 'pi',
          model: 'openai-codex/gpt-5.5',
          intelligenceLevel: 'xhigh',
          speed: 'fast',
          permissionMode: 'ask',
          chatMode: 'plan',
        },
      },
    },
  ])
  assert.equal(hash, '')
  assert.equal(replaced, false)
})

test('newtab start-chat can carry selected skill mention contexts', () => {
  const posted: Array<{ channel: string; payload: unknown }> = []
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  setTestWindow({
    location: { hash: '', assign: () => {}, replace: () => {} },
  })

  try {
    sendNewtabStartChat(
      (channel, payload) => posted.push({ channel, payload }),
      'fix this layout',
      undefined,
      [{ path: 'skill', id: 'visual-debug', label: 'visual-debug', commandId: 'visual-debug', kind: 'skill' }],
      '<p>fix this <span data-type="mention" data-path="skill">visual-debug</span> layout</p>',
    )
  } finally {
    restoreTestWindow(previousWindow)
  }

  assert.deepEqual(posted, [
    {
      channel: 'newtab:start-chat',
      payload: {
        prompt: 'fix this layout',
        mentionContexts: [
          { path: 'skill', id: 'visual-debug', label: 'visual-debug', commandId: 'visual-debug', kind: 'skill' },
        ],
        htmlContent: '<p>fix this <span data-type="mention" data-path="skill">visual-debug</span> layout</p>',
      },
    },
  ])
})

test('newtab start-chat carries path-backed recordings through the typed bridge only', () => {
  const posted: Array<{ channel: string; payload: unknown }> = []
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  let hash = ''
  setTestWindow({
    location: {
      set hash(next: string) {
        hash = next
      },
      get hash() {
        return hash
      },
    },
  })

  try {
    sendNewtabStartChat(
      (channel, payload) => posted.push({ channel, payload }),
      'inspect this',
      undefined,
      undefined,
      undefined,
      [{
        id: 'picked-file-1',
        attachmentKind: 'video',
        absolutePath: '/tmp/recording.mov',
        originalName: 'recording.mov',
        mimeType: 'video/quicktime',
        size: 120_000_000,
        createdAt: 123,
      }],
    )
  } finally {
    restoreTestWindow(previousWindow)
  }

  assert.deepEqual(posted, [
    {
      channel: 'newtab:start-chat',
      payload: {
        prompt: 'inspect this',
        imageAttachments: [{
          id: 'picked-file-1',
          attachmentKind: 'video',
          absolutePath: '/tmp/recording.mov',
          originalName: 'recording.mov',
          mimeType: 'video/quicktime',
          size: 120_000_000,
          createdAt: 123,
        }],
      },
    },
  ])
  assert.equal(hash, '')
})

test('newtab file attachments flow from picker and drop into the seeded chat send', async () => {
  const newtabPageSource = await readFile(newtabPagePath, 'utf8')
  const hostBridgeSource = await readFile(newtabHostBridgePath, 'utf8')
  const subscriptionSource = await readFile(newtabStartChatSubscriptionPath, 'utf8')
  const attachFilesSubscriptionSource = await readFile(newtabAttachmentServicePath, 'utf8')
  const routingSource = await readFile(chatTabRoutingPath, 'utf8')
  const chatHostSource = await readFile(chatHostPath, 'utf8')
  const chatSendSource = await readFile(chatSendPath, 'utf8')
  const mainIndexSource = await readFile(mainIndexPath, 'utf8')
  const mainImageAttachmentsSource = await readFile(mainImageAttachmentsPath, 'utf8')

  assert.match(
    newtabPageSource,
    /sendNewtabStartChat\(post,[\s\S]*imageAttachments\)/,
    'internal newtab should include image attachments when it starts chat',
  )
  assert.match(
    newtabPageSource,
    /createAttachedFilesFromImageAttachments/,
    'file-picker responses should restore attachment cards with payloads on internal newtab',
  )
  assert.match(
    newtabPageSource,
    /createImageAttachmentMetadata\(file, 'drop'\)/,
    'dropped files should preserve their native path and classified attachment kind',
  )
  assert.match(
    newtabPageSource,
    /Array\.from\(fileList\)\.filter\(isSupportedAttachmentFile\)/,
    'newtab drops should accept every supported attachment type, including recordings',
  )
  assert.match(
    attachFilesSubscriptionSource,
    /result\.attachments \?\? result\.imageAttachments \?\? \[\]/,
    'the native picker should prefer the generic attachment collection over the legacy image-only field',
  )
  assert.match(
    newtabPageSource,
    /sendNewtabStartChat\(post,[\s\S]*imageAttachments\)/,
    'extension newtab dispatch should carry selected or dropped images',
  )
  assert.match(
    hostBridgeSource,
    /imageAttachments: payload\.imageAttachments \?\? \[\]/,
    'host bridge should fan image attachments back to the internal newtab page after picker selection',
  )
  assert.match(
    subscriptionSource,
    /seedImageAttachments: imageAttachments/,
    'newtab start-chat subscription should pass images into chat routing',
  )
  assert.match(
    routingSource,
    /options\.seedImageAttachments/,
    'chat routing should persist images alongside the pending seed',
  )
  assert.match(
    chatHostSource,
    /pendingSeedImageAttachmentsByBrowserTabId/,
    'chat host should store pending seed image attachments by browser tab',
  )
  assert.match(chatSendSource, /submitText\(seed\.prompt, \{[\s\S]*?imageAttachments: seed\.imageAttachments/)
  assert.match(chatSendSource, /persistImageAttachmentDataUrls\(\s*options\.attachments \?\? options\.imageAttachments/)
  assert.match(
    mainIndexSource,
    /createChatImageAttachmentsFromPaths/,
    'main file picker should delegate picked-image materialization out of the app entrypoint',
  )
  assert.match(
    mainImageAttachmentsSource,
    /data:\$\{mimeType\};base64,\$\{bytes\.toString\('base64'\)\}/,
    'main image attachment helper should materialize picked images as data URLs',
  )
  assert.match(
    mainImageAttachmentsSource,
    /if \(fileStats\.size > MAX_READ_IMAGE_BYTES\)[\s\S]*?return null[\s\S]*?await readFile\(/,
    'main image attachment helper should reject oversized files before reading them',
  )
  assert.match(
    mainImageAttachmentsSource,
    /downscaleImage\(/,
    'main image attachment helper should downscale oversized images instead of attaching them verbatim',
  )
})

test('newtab default-browser prompt uses typed bridge commands', async () => {
  const posted: Array<{ channel: string; payload: unknown }> = []
  const pageSource = await readFile(newtabPagePath, 'utf8')
  const internalChatSource = readChatPageSource('use-chat-page-bridge.ts')
  const commandHandlerSource = await readFile(commandHandlersPath, 'utf8')
  const runtimeSource = await readFile(newtabCommandServicePath, 'utf8')
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  let hash = ''

  setTestWindow({
    location: {
      set hash(next: string) {
        hash = next
      },
      get hash() {
        return hash
      },
    },
  })

  try {
    sendNewtabDefaultBrowserStatusRequest((channel, payload) => posted.push({ channel, payload }))
    sendNewtabSetDefaultBrowser((channel, payload) => posted.push({ channel, payload }))
  } finally {
    restoreTestWindow(previousWindow)
  }

  assert.deepEqual(posted[0], { channel: 'newtab:default-browser-status-request', payload: {} })
  assert.equal(posted[1]?.channel, 'newtab:set-default-browser')
  const requestId = (posted[1]?.payload as { requestId?: string } | undefined)?.requestId
  assert.equal(typeof requestId, 'string')
  assert.ok(requestId?.length)
  assert.equal(hash, '')
  assert.match(pageSource, /newtab-default-browser-prompt/, 'newtab should render the bottom default-browser prompt')
  assert.match(pageSource, /Radius works best as your default browser/, 'prompt should clearly describe the default-browser action')
  assert.match(
    pageSource,
    /useState<DefaultBrowserPromptState>\('visible'\)/,
    'prompt should render by default instead of waiting forever on a bridge response',
  )
  assert.match(
    pageSource,
    /if \(isDefault \|\| !canPrompt\) return 'dismissed'[\s\S]*?if \(current === 'pending'\) return 'visible'/,
    'newtab should dismiss completed or unavailable prompts and restore partial-registration prompts',
  )
  assert.match(
    internalChatSource,
    /if \(isDefault \|\| !canPrompt\) return 'dismissed'[\s\S]*?if \(current === 'pending'\) return 'visible'/,
    'internal chat should keep partial-registration prompts available too',
  )
  assert.match(
    pageSource,
    /setDefaultBrowserPromptState\('pending'\)[\s\S]*?sendNewtabSetDefaultBrowser\(post\)/,
    'prompt action should wait for completion status before dismissing',
  )
  assert.match(pageSource, /sendNewtabSetDefaultBrowser\(post\)/, 'prompt action should request the host action')
  assert.match(
    commandHandlerSource,
    /fanOutInternalPageMessage\(typed, 'newtab:default-browser-status'/,
    'host should report default-browser status back to the page',
  )
  assert.match(
    runtimeSource,
    /function defaultSetDefaultBrowser\(\): Promise<DefaultBrowserStatus> \{[\s\S]*window\.browserShell\.setDefaultBrowser\(\)[\s\S]*onSetDefaultBrowser: \(\) => this\.setDefaultBrowserAndRefresh/,
    'newtab command handler should call the main-process default-browser API',
  )
  assert.match(commandHandlerSource, /newtabCommand\.url\.blocked/)
  assert.equal(
    parseNewtabSetDefaultBrowserCommandUrl(`radius://chat/#set-default-browser-1?requestId=${requestId}`)?.requestId,
    requestId,
  )
})

test('default-browser prompts share a compact layout based on available width', async () => {
  for (const pagePath of [newtabPagePath, chatComposerPath]) {
    const source = await readFile(pagePath, 'utf8')
    assert.match(source, /className="newtab-default-browser-copy-full">Radius works best as your default browser/)
    assert.match(source, /className="newtab-default-browser-copy-compact">Make Radius your default/)
    assert.match(source, /aria-label="Dismiss default browser suggestion"/)
  }

  const styles = await readFile(browserShellStylesPath, 'utf8')
  assert.match(styles, /\.newtab-default-browser-prompt \{[^}]*container: default-browser-prompt \/ inline-size;[^}]*flex-wrap: nowrap;/)
  assert.match(styles, /\.newtab-default-browser-copy-compact \{\s*display: none;/)
  assert.match(
    styles,
    /@container default-browser-prompt \(max-width: 540px\) \{\s*\.newtab-default-browser-copy-full,\s*\.newtab-default-browser-secondary \{\s*display: none;\s*\}\s*\.newtab-default-browser-copy-compact \{\s*display: inline;/,
    'narrow composers should show shorter copy and only the primary action, even in wide windows',
  )
})

test('newtab skill mentions use the shared TipTap inline mention model', async () => {
  const source = await readFile(newtabPagePath, 'utf8')

  assert.match(source, /<TipTapEditor/, 'newtab composer should use the shared TipTap editor')
  assert.match(
    source,
    /createSkillSlashCommandSuggestion/,
    'newtab slash skills should be inserted through the shared skill suggestion command',
  )
  assert.match(
    source,
    /extractMentionContextsFromJSON/,
    'newtab submit should extract mention contexts from the TipTap document',
  )
  assert.match(
    source,
    /editor\?\.getHTML\(\)/,
    'newtab submit should preserve TipTap HTML so seeded user bubbles render mention chips',
  )
  assert.doesNotMatch(
    source,
    /newtab-skill-chip|selectedSkills|activeSkillQueryFor/,
    'newtab skills should not be managed as separate flex chips outside the editable document',
  )
})

test('newtab composer has the same file drop affordance as chat inputs', async () => {
  const source = await readFile(newtabPagePath, 'utf8')
  const styles = await readFile(browserShellStylesPath, 'utf8')

  assert.match(source, /dragEventContainsFiles/, 'newtab drag state should accept OS file drags')
  assert.match(source, /data-newtab-file-drop-active/, 'newtab should mark the active file drop target')
  assert.doesNotMatch(source, /data-newtab-file-drop-indicator/, 'newtab should not replace the composer with a drop indicator')
  assert.doesNotMatch(source, /newtab-card--file-drag-over/, 'newtab should not resize the card while dragging')
  assert.doesNotMatch(source, /newtab-composer-shell--drag-over/, 'newtab should not replace the composer shell while dragging')
  assert.doesNotMatch(source, /Drop files here to attach/, 'newtab drag affordance should stay to the outline only')
  assert.match(source, /ImagePreviewCard/, 'dropped screenshots should render the same image cards as chat input')
  assert.match(source, /PageReferenceCard/, 'dialog-selected files without previews should still render as cards')
  assert.match(source, /data-newtab-attachment-cards/, 'newtab should render attached files in a card strip')
  assert.match(source, /createAttachedFilesFromDrop/, 'dropped screenshot files should attach to composer state')
  assert.match(source, /removeAttachedFile/, 'newtab attachment cards should be removable')
  assert.doesNotMatch(source, /file\{attachedFiles\.length === 1/, 'newtab should not collapse attachments into a count pill')

  const dropMarkerIndex = source.indexOf('data-newtab-file-drop-active')
  const bottomStripIndex = source.indexOf('<div className="newtab-controls">')
  assert.ok(dropMarkerIndex > -1 && bottomStripIndex > -1 && dropMarkerIndex < bottomStripIndex)

  assert.match(styles, /\.newtab-composer-shell\s*\{[^}]*display: flex/)
  assert.match(styles, /\.newtab-composer-shell\s*\{[^}]*background: var\(--newtab-card-bg\)/)
  assert.match(styles, /\.newtab-composer-shell\s*\{[^}]*box-shadow: none/)
  assert.match(styles, /\.newtab-composer-shell\s*\{[^}]*min-height: 106px/)
  assert.match(styles, /\.newtab-card--has-attachments \.newtab-composer-shell\s*\{[^}]*min-height: 178px/)
  const newtabDropStyle = styles.match(/\.newtab-composer-shell\[data-newtab-file-drop-active='true'\]\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(newtabDropStyle, /border-color: rgb\(96 165 250\)/)
  assert.match(newtabDropStyle, /box-shadow: none/)
  assert.doesNotMatch(newtabDropStyle, /0 0 0 2px/, 'newtab drop stroke should match the normal input border width')
  const sharedDropStyle = styles.match(/\.browser-shell-chat-input-drop-outline\s*\{[^}]*\}/)?.[0] ?? ''
  assert.match(sharedDropStyle, /border-color: rgb\(96 165 250\)/)
  assert.doesNotMatch(sharedDropStyle, /0 0 0 2px/, 'shared chat drop stroke should match the normal input border width')
  assert.match(styles, /\.newtab-tiptap-editor\s*\{[^}]*overflow-wrap: anywhere/)
  assert.doesNotMatch(styles, /\.newtab-card::before\s*\{[^}]*height: 106px/)
  assert.match(styles, /\.newtab-attachment-strip/)
  assert.doesNotMatch(styles, /\.newtab-drop-target/)
})

test('legacy start-chat command URLs are consumed without starting a chat', async () => {
  const source = await readFile(commandHandlersPath, 'utf8')

  assert.match(
    source,
    /if \(!rawUrl \|\| !isNewtabCommandNavigationUrl\(rawUrl\)\) return false/,
  )
  assert.match(
    source,
    /const alreadyHandled = markUrlHandledOnce\(state, rawUrl\)/,
    'blocked command URLs should stay tracked across repeated observations',
  )
  assert.doesNotMatch(source, /parseNewtabStartChatCommandUrl\(rawUrl\)/)
})

test('start-chat command navigations are intercepted before chrome-error commits', async () => {
  const commandHandlerSource = await readFile(commandHandlersPath, 'utf8')
  const runtimeSource = await readFile(activeContentViewCommandServicePath, 'utf8')

  assert.match(
    runtimeSource,
    /addEventListener\('will-navigate', handleWillNavigate\)/,
    'contentview command navigations should be observed before failed navigation commits',
  )
  assert.match(
    runtimeSource,
    /observeStateUrl\(rawUrl, \{ source: 'navigation' \}\)/,
    'will-navigate should mark command URLs as navigation-sourced',
  )
  assert.match(
    runtimeSource,
    /typedEvent\.preventDefault\?\.\(\)/,
    'handled command URLs should cancel the native navigation',
  )
  assert.match(
    commandHandlerSource,
    /Never turn a URL into an internal-page command/,
    'intercepted command navigations must remain inert',
  )
})

test('newtab page messages are consumed from the bound contentview element', async () => {
  const commandHandlerSource = await readFile(commandHandlersPath, 'utf8')
  const runtimeSource = await readFile(activeContentViewCommandServicePath, 'utf8')

  assert.match(
    commandHandlerSource,
    /handlePageMessage\(channel: string, payload: unknown\): boolean/,
    'newtab command handlers should expose a direct page-message consumer',
  )
  assert.match(
    runtimeSource,
    /addEventListener\('internal-page-message', handleInternalPageMessage\)/,
    'the active contentview should listen for page bridge events directly',
  )
  assert.match(
    runtimeSource,
    /handlePageMessage\(channel, payload\)/,
    'contentview page messages should flow through the same deduped command handlers',
  )
})

test('internal-page commands subscribe per tab and split from the emitting tab', async () => {
  const commandHandlerSource = await readFile(commandHandlersPath, 'utf8')
  const runtimeSource = await readFile(internalPageCommandSubscriptionServicePath, 'utf8')
  const contentRuntimeSource = await readFile(contentViewRuntimePath, 'utf8')
  const newtabCommandServiceSource = await readFile(newtabCommandServicePath, 'utf8')
  const splitServiceSource = await readFile(tabSplitServicePath, 'utf8')

  assert.match(
    runtimeSource,
    /for \(const webContents of binding\.manager\.list\(\)\) \{[\s\S]*this\.scheduleSubscribe\(owner, generation, webContents, 'initial'\)[\s\S]*binding\.manager\.onTabAdded\(\(webContents\) => \{/,
    'typed internal-page commands should schedule attachment for every tab, including visible inactive split cells',
  )
  assert.match(
    runtimeSource,
    /binding\.buildHandlers\(webContents\)[\s\S]*handlers\.subscribe\(\{ signal: controller\.signal \}\)/,
    'the window service should attach the typed command bridge through cancellable subscriptions',
  )
  assert.match(
    runtimeSource,
    /private readonly pending = new Map<WebContentsHandle, AbortController>\(\)/,
    'pending per-tab newtab command subscriptions should be cancellable while they wait for restored bridges',
  )
  assert.doesNotMatch(
    contentRuntimeSource,
    /ensureNewtabCommandSubscriptionsRef|newtabCommands\.subscribe/,
    'React should no longer own the per-WebContents command subscription lifecycle',
  )
  assert.match(
    commandHandlerSource,
    /addEventListener\('ipc-message', onRawIpcMessage\)[\s\S]*waitForNewtabInternalPageMessageBridge\(typed, options\)/,
    'raw ipc should be attached before waiting so pending restored-tab submits are not dropped',
  )
  assert.match(
    commandHandlerSource,
    /waitForNewtabInternalPageMessageBridge\(typed, options\)/,
    'newtab command handlers should wait for the real typed bridge before resolving subscribe()',
  )
  assert.match(
    commandHandlerSource,
    /NEWTAB_INTERNAL_PAGE_BRIDGE_WAIT_TIMEOUT_MS[\s\S]*newtabSubscriptionTimeoutError/,
    'newtab command bridge waits should be bounded instead of leaving restored tabs pending forever',
  )
  assert.match(
    commandHandlerSource,
    /let typedMessageBridgeAttached = false[\s\S]*if \(typedMessageBridgeAttached\) return[\s\S]*typedMessageBridgeAttached = true/,
    'raw ipc fallback should stop handling duplicate page messages after typed listeners attach',
  )
  assert.match(
    commandHandlerSource,
    /const internalPages = typed\.internalPages[\s\S]*internalPages\.onMessage\(channel, handler\)/,
    'internalPages.onMessage should be called with its receiver preserved',
  )
  assert.doesNotMatch(
    commandHandlerSource,
    /onMessage\?\.\(channel, handler\) \?\? \(\(\) => \{\}\)/,
    'missing internalPages.onMessage must not install noop listeners and mark a restored background tab subscribed',
  )
  assert.match(
    runtimeSource,
    /this\.retrySubscribe\(owner, generation, webContents\)/,
    'timed-out restored-tab bridge subscriptions should be retried after pending cleanup',
  )
  assert.match(
    runtimeSource,
    /for \(const timer of this\.retryTimers\) clearTimeout\(timer\)/,
    'scheduled restored-tab subscription retries should be cancelled when the runtime unmounts',
  )
  assert.match(
    newtabCommandServiceSource,
    /onOpenUrlInSplit\(url, activeWebContents\.id\)/,
    'split open-url commands should anchor to the tab that emitted the command',
  )
  assert.match(
    contentRuntimeSource,
    /onOpenUrlInSplit: \(url, anchorTabId\) => \{\s*void splitTabWithUrl\(url, 'right', \{ anchorTabId \}\)/,
    'split open-url commands should pass the anchor separately from the right-side split direction',
  )
  assert.match(
    splitServiceSource,
    /const requestedAnchorTabId[\s\S]*const anchorTabId = requestedAnchorTabId[\s\S]*const anchor = anchorTabId === null[\s\S]*binding\.workspaceModel\.splitWithNewTab\(anchor\.id, url, \{[\s\S]*direction,[\s\S]*activeTab: 'created'/,
    'splitTabWithUrl should pass the requested anchor into the native split creation path',
  )
})

test('newtab open-url commands resolve Radius Chrome-WebUI aliases before navigation', async () => {
  const commandHandlerSource = await readFile(commandHandlersPath, 'utf8')
  const runtimeSource = await readFile(newtabCommandServicePath, 'utf8')
  const hostBridgeSource = await readFile(newtabHostBridgePath, 'utf8')
  const contentViewControlsSource = await readFile(contentViewControlsPath, 'utf8')

  assert.match(
    commandHandlerSource,
    /onOpenUrl\(resolveInternalPageAlias\(url\), \{\s*fullscreen: payload\?\.fullscreen === true,\s*\}\)/,
    'typed newtab open-url messages should resolve radius:// chrome-webui aliases before loading',
  )
  assert.doesNotMatch(
    commandHandlerSource,
    /onOpenUrl\(resolveInternalPageAlias\(openUrl\)\)/,
    'URL fallbacks must not be promoted into trusted open-url commands',
  )
  assert.match(
    runtimeSource,
    /onOpenUrl: \(url, options\) => \{\s*this\.currentBinding\(owner, generation\)\?\.onOpenUrl\(activeWebContents, url, options\)/,
    'runtime newtab open-url callback should not load user-facing radius:// chrome-webui aliases directly',
  )
  assert.match(
    hostBridgeSource,
    /const loadTarget = resolveInternalPageAlias\(targetUrl\)/,
    'history/replace navigation helpers should resolve user-facing radius:// aliases before replacing location',
  )
  assert.match(
    contentViewControlsSource,
    /typedWebContents\.loadURL\(resolveInternalPageAlias\(target\)\)/,
    'standalone contentview controls should use the same alias resolver as tab runtime controls',
  )
})

test('start-chat submissions activate the current chat extension page in place', async () => {
  const source = await readFile(commandHandlersPath, 'utf8')
  const runtimeSource = await readFile(contentViewRuntimePath, 'utf8')

  assert.match(
    source,
    /handleStartChat[\s\S]*navigationMode: 'replace'/,
    'typed Enter submit should request replace semantics for the current chat tab',
  )
  assert.doesNotMatch(source, /parseNewtabStartChatHashCommandUrl\(rawUrl\)/)
  assert.match(
    runtimeSource,
    /isRadiusCoreChatInPlaceRouteTransition\(wc\.url, loadTarget\)/,
    'Radius Core chat transitions should stay inside the mounted extension page',
  )
})

test('start-chat hash fallback is scrubbed without execution', async () => {
  const source = await readFile(commandHandlersPath, 'utf8')

  assert.match(
    source,
    /isNewtabCommandNavigationUrl\(rawUrl\)/,
    'host should identify URL-encoded command attempts',
  )
  assert.match(
    source,
    /clearWebContentsHash\(typed\)/,
    'hash command attempts should be removed from the visible URL',
  )
  assert.doesNotMatch(source, /htmlContent: hashHtmlContent/)
})

test('newtab start-chat opens the current tab chat route', async () => {
  const source = await readFile(newtabStartChatSubscriptionPath, 'utf8')
  const tabsContextSource = await readFile(tabsContextPath, 'utf8')

  assert.match(
    source,
    /this\.events\.subscribeStartChat\(this\.handleNewtabStartChat\)/,
    'newtab suggestions should route to the current-tab full chat surface',
  )
  assert.doesNotMatch(tabsContextSource, /useNewtabStartChatSubscription/)
})

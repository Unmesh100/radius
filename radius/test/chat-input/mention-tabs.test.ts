import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildAllTabsMentionContent,
  buildBrowserTabMentionContent,
  filterBrowserShellMentionTabs,
  type BrowserShellMentionTab,
} from '../../src/renderer/features/chat/input/browser-shell-mention-tabs.ts'
import { extractMentionContextsFromJSON } from '../../src/renderer/features/chat/input/browser-shell-mention-context.ts'

const RADIUS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const sourcePath = (...segments: string[]) => join(RADIUS_ROOT, 'src', ...segments)

const SAMPLE_TABS: BrowserShellMentionTab[] = [
  {
    tabId: 1,
    title: 'GitHub - microsoft/typescript',
    url: 'https://github.com/microsoft/typescript',
    favicon: 'https://github.githubassets.com/favicon.ico',
    active: true,
  },
  {
    tabId: 2,
    title: 'TipTap docs',
    url: 'https://tiptap.dev/docs',
    favicon: undefined,
    active: false,
  },
]

test('filterBrowserShellMentionTabs matches title and url substrings (case-insensitive)', () => {
  assert.equal(filterBrowserShellMentionTabs(SAMPLE_TABS, '').length, SAMPLE_TABS.length)
  assert.deepEqual(
    filterBrowserShellMentionTabs(SAMPLE_TABS, 'tiptap').map((tab) => tab.tabId),
    [2],
  )
  assert.deepEqual(
    filterBrowserShellMentionTabs(SAMPLE_TABS, 'GITHUB.COM').map((tab) => tab.tabId),
    [1],
  )
  assert.equal(filterBrowserShellMentionTabs(SAMPLE_TABS, 'no-match').length, 0)
})

test('buildBrowserTabMentionContent produces a TipTap mention payload with favicon and url', () => {
  const payload = buildBrowserTabMentionContent(SAMPLE_TABS[0])
  assert.deepEqual(payload, {
    type: 'mention',
    attrs: {
      id: 'tab:1',
      tabId: 'tab:1',
      kind: 'browser-tab',
      label: 'GitHub - microsoft/typescript',
      path: 'browser-tab',
      url: 'https://github.com/microsoft/typescript',
      favicon: 'https://github.githubassets.com/favicon.ico',
    },
  })
})

test('buildBrowserTabMentionContent falls back to url then synthetic label when title is empty', () => {
  const noTitle = buildBrowserTabMentionContent({
    tabId: 7,
    title: '',
    url: 'https://example.com/page',
    favicon: undefined,
    active: false,
  })
  assert.equal(noTitle.attrs.label, 'https://example.com/page')

  const noTitleNoUrl = buildBrowserTabMentionContent({
    tabId: 9,
    title: '',
    url: '',
    favicon: undefined,
    active: false,
  })
  assert.equal(noTitleNoUrl.attrs.label, 'Tab 9')
})

test('extractMentionContextsFromJSON keeps browser-tab mentions and tags with kind', () => {
  const contexts = extractMentionContextsFromJSON({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'mention',
            attrs: {
              id: 'tab:1',
              tabId: 'tab:1',
              kind: 'browser-tab',
              label: 'GitHub - microsoft/typescript',
              path: 'browser-tab',
              url: 'https://github.com/microsoft/typescript',
              favicon: 'https://github.githubassets.com/favicon.ico',
            },
          },
          {
            type: 'mention',
            attrs: {
              id: 'visual-debug',
              label: '/visual-debug',
              path: 'skill',
              commandId: 'visual-debug',
            },
          },
        ],
      },
    ],
  })

  assert.equal(contexts.length, 2)
  const tabMention = contexts.find((c) => c.path === 'browser-tab')
  assert.ok(tabMention)
  assert.equal(tabMention.kind, 'browser-tab')
  assert.equal(tabMention.tabId, 'tab:1')
  assert.equal(tabMention.url, 'https://github.com/microsoft/typescript')
  const skillMention = contexts.find((c) => c.path === 'skill')
  assert.ok(skillMention)
  assert.equal(skillMention.kind, 'skill')
})

test('extractMentionContextsFromJSON preserves absolute file mention paths', () => {
  const contexts = extractMentionContextsFromJSON({
    type: 'doc',
    content: [{
      type: 'paragraph',
      content: [{
        type: 'mention',
        attrs: {
          id: '/workspace/src/send.ts',
          label: 'send.ts',
          path: '/workspace/src/send.ts',
          kind: 'file',
        },
      }],
    }],
  })

  assert.deepEqual(contexts, [{
    path: '/workspace/src/send.ts',
    kind: 'file',
    id: '/workspace/src/send.ts',
    label: 'send.ts',
    startLine: undefined,
    endLine: undefined,
    commandId: undefined,
    url: undefined,
    favicon: undefined,
    tabContexts: undefined,
    tabId: undefined,
    embeddedTabIds: undefined,
  }])
})

test('extractMentionContextsFromJSON prefers explicit tabId and kind metadata when present', () => {
  const contexts = extractMentionContextsFromJSON({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'mention',
            attrs: {
              id: 'legacy-id',
              tabId: 'tab:99',
              kind: 'browser-tab',
              label: 'Explicit tab',
              path: 'browser-tab',
              url: 'https://example.com/explicit',
            },
          },
        ],
      },
    ],
  })

  assert.equal(contexts.length, 1)
  assert.equal(contexts[0]?.kind, 'browser-tab')
  assert.equal(contexts[0]?.id, 'legacy-id')
  assert.equal(contexts[0]?.tabId, 'tab:99')
})

test('synthetic mention tabContexts preserve member favicons', () => {
  const node = buildAllTabsMentionContent({
    kind: 'all-tabs',
    label: 'All',
    tabIds: [1, 2],
    tabs: SAMPLE_TABS,
  })
  const contexts = extractMentionContextsFromJSON({
    type: 'doc',
    content: [{ type: 'paragraph', content: [node] }],
  })

  assert.equal(contexts.length, 1)
  assert.equal(
    contexts[0]?.tabContexts?.[0]?.favicon,
    'https://github.githubassets.com/favicon.ico',
  )
})

test('chat tab favicons reuse Radius internal dark-mode treatment', () => {
  const faviconSource = readFileSync(sourcePath(
    'renderer/features/chat/input/browser-shell-tab-favicon.tsx',
  ), 'utf8')
  const stylesSource = readFileSync(sourcePath(
    'renderer/shared/styles/browser-shell.css',
  ), 'utf8')

  assert.match(
    faviconSource,
    /isRadiusInternalPageFavicon\(faviconSrc\)/,
    'chat-rendered tab favicons should detect Radius internal favicon data URIs',
  )
  assert.match(
    faviconSource,
    /data-radius-internal-favicon=\{isRadiusFavicon \? 'true' : undefined\}/,
    'chat-rendered Radius favicon images should opt into the shared dark-mode filter',
  )
  assert.match(
    stylesSource,
    /img\[data-radius-internal-favicon='true'\][\s\S]*?filter: brightness\(0\) invert\(1\);/,
    'shared dark-mode Radius favicon CSS should also apply to directly-marked chat images',
  )
})

test('pasted-link interactions stay isolated from tab mention rendering', () => {
  const inputExtensionsSource = readFileSync(join(
    RADIUS_ROOT,
    '..',
    'packages/chat-ui/src/composer/createChatInputExtensions.tsx',
  ), 'utf8')
  const linkMenuSource = readFileSync(join(
    RADIUS_ROOT,
    '..',
    'packages/chat-ui/src/composer/ComposerLinkMenu.tsx',
  ), 'utf8')
  const suggestionMenuSource = readFileSync(sourcePath(
    'renderer/features/chat/input/browser-shell-suggestion-menu.tsx',
  ), 'utf8')
  const stylesSource = readFileSync(sourcePath(
    'renderer/shared/styles/browser-shell.css',
  ), 'utf8')

  assert.match(
    inputExtensionsSource,
    /HTMLAttributes:\s*\{\s*'data-chat-composer-link': '',?\s*\}/,
    'only TipTap link marks should opt into the PR 646 interaction treatment',
  )
  assert.match(
    linkMenuSource,
    /closest\('a\[data-chat-composer-link\]\[href\]'\)/,
    'the pasted-link action menu should ignore mention node views and unrelated anchors',
  )
  assert.match(
    suggestionMenuSource,
    /onPointerDown=\{\(event\) => \{\s*if \(row\.disabled\) return\s*[\s\S]*?event\.preventDefault\(\)/,
    'pointer selection should keep the editor focused until the suggestion click commits',
  )
  assert.match(
    stylesSource,
    /\.ProseMirror a \{\s*color: #1683ff;/,
    'unrelated inline anchors should retain their pre-PR light-theme color',
  )
  assert.match(
    stylesSource,
    /\.ProseMirror a\[data-chat-composer-link\][^{]*\{\s*color: #339cff;\s*\}/,
    'the new pasted-link color should apply only to opted-in link marks',
  )
  assert.match(
    stylesSource,
    /\.ProseMirror a\[data-chat-composer-link-active\][^{]*\{\s*text-decoration-style: dotted;/,
    'the dotted underline should apply only while a pasted link is active',
  )
})

test('tab mention menu previews the selected browser tab in tab chrome', () => {
  const suggestionMenuSource = readFileSync(sourcePath(
    'renderer/features/chat/input/browser-shell-suggestion-menu.tsx',
  ), 'utf8')
  const tabSuggestionSource = readFileSync(sourcePath(
    'renderer/features/chat/input/browser-shell-tab-mention-suggestion.tsx',
  ), 'utf8')
  const inputExtensionsSource = readFileSync(sourcePath(
    'renderer/features/chat/input/browser-shell-chat-input-extensions.ts',
  ), 'utf8')
  const internalChatSource = readFileSync(sourcePath(
    'renderer/internal-pages/chat/use-chat-attachments.tsx',
  ), 'utf8')
  const chatBridgeSource = readFileSync(sourcePath(
    'renderer/features/tabs/hooks/chat-command-bridge.ts',
  ), 'utf8')

  assert.match(
    suggestionMenuSource,
    /onSelectedItemChange\?: \(item: TItem \| null\) => void/,
    'shared suggestion menu should expose selected-item changes',
  )
  assert.match(
    suggestionMenuSource,
    /emitSelectedItemChange\(nextIndex\)/,
    'shared suggestion menu should emit preview changes during keyboard navigation',
  )
  assert.match(
    suggestionMenuSource,
    /onMouseEnter=\{\(\) => \{\s*(?:if \(row\.disabled\) return\s*)?setSelectedIndex\(index\)\s*emitSelectedItemChange\(index\)/,
    'shared suggestion menu should emit preview changes during pointer navigation',
  )
  assert.match(
    tabSuggestionSource,
    /function previewTabIdForMentionItem\(item: BrowserShellMentionItem \| null \| undefined\): number \| null \{\s*return item\?\.kind === 'tab' \? item\.tab\.tabId : null/,
    'tab suggestion selection should preview only concrete browser-tab rows',
  )
  assert.match(
    tabSuggestionSource,
    /onMentionTabPreviewChange\(previewTabIdForMentionItem\(props\.items\[0\]\)\)/,
    'tab suggestion renderer should preview the first result when the menu opens or updates',
  )
  assert.match(
    tabSuggestionSource,
    /onMentionTabPreviewChange\(null\)\s*component\?\.destroy\(\)/,
    'tab suggestion renderer should clear previews when the menu is destroyed',
  )
  assert.match(
    inputExtensionsSource,
    /onMentionTabPreviewChange,\s*getMentionWorkspaceRoots,\s*\)/,
    'chat input extensions should forward the tab preview callback into the mention suggestion',
  )
  assert.match(internalChatSource, /onMentionTabPreviewChange: handleMentionTabPreviewChange/)
  assert.match(
    internalChatSource,
    /post\('chat:command', \{ type: 'preview-tab', tabId \}\)/,
    'internal chat pages should send preview-tab commands directly to the host UI bridge',
  )
  assert.match(
    chatBridgeSource,
    /'preview-tab': \(command\) => \{[\s\S]*?getDeps\(\)\.setPopoverPreviewTabId\(command\.tabId\)/,
    'internal chat preview-tab commands should update the host tab preview state',
  )
  for (const tabId of [0, 42, null]) {
    assert.deepEqual(toChatPageCommand({ type: 'preview-tab', tabId }), { type: 'preview-tab', tabId })
  }
  assert.deepEqual(toChatPageCommand({ type: 'preview-tab', tabId: NaN }), { type: 'preview-tab', tabId: null })
  assert.match(
    chatBridgeSource,
    /function buildStartComposerContext\([\s\S]*?openBrowserTabs = browserTabs\.map\(browserTabContextFromHostTab\)/,
    'no-chat internal start composers should build mentionable open-tab context',
  )
  assert.match(
    chatBridgeSource,
    /const startContext = buildStartComposerContext\(\s*activeTab,\s*getDeps\(\)\.browserTabs,\s*getDeps\(\)\.currentProfileId,?\s*\)\s*sendChatSnapshot\(null, true, DEFAULT_CHAT_CHROME_TITLE, undefined, startContext\)/,
    'no-chat internal snapshots should include start-composer tab context',
  )
})

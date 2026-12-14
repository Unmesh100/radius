import test from 'node:test'
import assert from 'node:assert/strict'
import type { MentionContextDescriptor } from '@inspector/contracts'

import {
  buildPageReferencesForSend,
  pageReferencesFromTabAttachments,
} from '../../src/renderer/features/chat/input/browser-shell-page-references.ts'
import { buildTabAttachments } from '../../src/renderer/internal-pages/chat/chat-send-payload.ts'

test('buildPageReferencesForSend uses the current browser tab when there are no explicit tab mentions', () => {
  const result = buildPageReferencesForSend({
    tabAttachments: [],
    currentBrowserTab: {
      tabId: 'tab:4',
      title: 'X Home',
      url: 'https://x.com/home',
    },
  })

  assert.equal(result.usedImplicitCurrentTab, true)
  assert.deepEqual(result.pageReferences, [
    {
      id: 'tab:4',
      path: 'browser-tab',
      kind: 'browser-tab',
      tabId: 'tab:4',
      label: 'X Home',
      url: 'https://x.com/home',
    },
  ])
})

test('implicit current tab page references preserve the displayed favicon', () => {
  const result = buildPageReferencesForSend({
    tabAttachments: [],
    currentBrowserTab: {
      tabId: 'tab:9',
      title: 'YouTube',
      url: 'https://www.youtube.com/watch?v=abc',
      favicon: 'https://www.youtube.com/s/desktop/favicon.ico',
    },
  })

  assert.equal(result.usedImplicitCurrentTab, true)
  assert.deepEqual(result.pageReferences, [
    {
      id: 'tab:9',
      path: 'browser-tab',
      kind: 'browser-tab',
      tabId: 'tab:9',
      label: 'YouTube',
      url: 'https://www.youtube.com/watch?v=abc',
      favicon: 'https://www.youtube.com/s/desktop/favicon.ico',
    },
  ])
})

test('explicit browser-tab mentions are sent alongside the implicit current tab', () => {
  const result = buildPageReferencesForSend({
    tabAttachments: [
      {
        kind: 'browser-tab',
        tabId: 'tab:7',
        tabIds: ['tab:7'],
        title: 'Docs',
        url: 'https://docs.example.com',
        favicon: 'https://docs.example.com/favicon.ico',
      },
    ],
    currentBrowserTab: {
      tabId: 'tab:4',
      title: 'X Home',
      url: 'https://x.com/home',
    },
  })

  assert.equal(result.usedImplicitCurrentTab, true)
  assert.deepEqual(result.pageReferences, [
    {
      id: 'tab:4',
      path: 'browser-tab',
      kind: 'browser-tab',
      tabId: 'tab:4',
      label: 'X Home',
      url: 'https://x.com/home',
    },
    {
      id: 'tab:7',
      path: 'browser-tab',
      kind: 'browser-tab',
      tabId: 'tab:7',
      label: 'Docs',
      url: 'https://docs.example.com',
      favicon: 'https://docs.example.com/favicon.ico',
    },
  ])
})

test('explicit mentions of the current tab do not duplicate the implicit reference', () => {
  const result = buildPageReferencesForSend({
    tabAttachments: [
      {
        kind: 'browser-tab',
        tabId: 'tab:4',
        tabIds: ['tab:4'],
        title: 'X Home',
        url: 'https://x.com/home',
      },
    ],
    currentBrowserTab: {
      tabId: '4',
      title: 'X Home',
      url: 'https://x.com/home',
    },
  })

  assert.equal(result.usedImplicitCurrentTab, true)
  assert.deepEqual(result.pageReferences, [
    {
      id: '4',
      path: 'browser-tab',
      kind: 'browser-tab',
      tabId: '4',
      label: 'X Home',
      url: 'https://x.com/home',
    },
  ])
})

test('explicit mentions of the current tab enrich the implicit sent page reference', () => {
  const result = buildPageReferencesForSend({
    tabAttachments: [
      {
        kind: 'browser-tab',
        tabId: 'tab:4',
        tabIds: ['tab:4'],
        title: 'GitHub - seti-ui',
        url: 'https://github.com/jesseweed/seti-ui',
        favicon: 'https://github.githubassets.com/favicons/favicon.svg',
      },
    ],
    currentBrowserTab: {
      tabId: '4',
      title: 'GitHub - seti-ui',
      url: 'https://github.com/jesseweed/seti-ui',
    },
  })

  assert.equal(result.usedImplicitCurrentTab, true)
  assert.deepEqual(result.pageReferences, [
    {
      id: '4',
      path: 'browser-tab',
      kind: 'browser-tab',
      tabId: '4',
      label: 'GitHub - seti-ui',
      url: 'https://github.com/jesseweed/seti-ui',
      favicon: 'https://github.githubassets.com/favicons/favicon.svg',
    },
  ])
})

test('implicit current tab references skip internal browser pages', () => {
  const result = buildPageReferencesForSend({
    tabAttachments: [],
    currentBrowserTab: {
      tabId: 'tab:4',
      title: 'New Tab',
      url: 'radius://newtab',
    },
  })

  assert.equal(result.usedImplicitCurrentTab, false)
  assert.deepEqual(result.pageReferences, [])
})

test('multi-tab mentions expand into one sent page reference per website', () => {
  const refs = pageReferencesFromTabAttachments([
    {
      kind: 'tab-group',
      tabIds: ['tab:1', 'tab:3'],
      label: 'This split (2)',
      tabContexts: [
        {
          tabId: 'tab:1',
          title: 'Left Split',
          url: 'https://left.test/page',
        },
        {
          tabId: 'tab:3',
          title: 'Right Split',
          url: 'https://right.test/page',
        },
      ],
    },
  ])

  assert.deepEqual(
    refs.map((ref) => [ref.tabId, ref.label, ref.url]),
    [
      ['tab:1', 'Left Split', 'https://left.test/page'],
      ['tab:3', 'Right Split', 'https://right.test/page'],
    ],
  )
})

test('resubmitting a sent page reference rebuilds browser-tab attachments', () => {
  const attachments = buildTabAttachments([
    {
      path: 'browser-tab',
      kind: 'browser-tab',
      id: 'tab:9',
      tabId: 'tab:9',
      label: 'Docs',
      url: 'https://docs.example.com',
      favicon: 'https://docs.example.com/favicon.ico',
    },
  ])

  assert.deepEqual(attachments, [
    {
      kind: 'browser-tab',
      tabId: 'tab:9',
      tabIds: ['tab:9'],
      title: 'Docs',
      label: 'Docs',
      url: 'https://docs.example.com',
      favicon: 'https://docs.example.com/favicon.ico',
      windowId: undefined,
      partition: undefined,
    },
  ])
})

test('resubmitting a grouped tab mention preserves embedded member tabs', () => {
  const tabContexts = [
    {
      tabId: 'tab:1',
      title: 'Left Split',
      url: 'https://left.test/page',
    },
    {
      tabId: 'tab:3',
      title: 'Right Split',
      url: 'https://right.test/page',
    },
  ]
  const groupMention: MentionContextDescriptor & { embeddedTabIds: string } = {
    path: 'tab-group',
    kind: 'tab-group',
    id: 'group:active-split',
    label: 'This split (2)',
    tabId: 'group:active-split',
    tabContexts,
    embeddedTabIds: 'tab:1,tab:3',
  }

  const attachments = buildTabAttachments([groupMention])

  assert.deepEqual(attachments, [
    {
      kind: 'tab-group',
      tabIds: ['tab:1', 'tab:3'],
      tabContexts,
      label: 'This split (2)',
      windowId: undefined,
      partition: undefined,
    },
  ])
})

test('resubmitting a sent page reference preserves the transcript attachment metadata', () => {
  const pageReference = {
    id: 'tab:9',
    path: 'browser-tab',
    kind: 'browser-tab' as const,
    tabId: 'tab:9',
    label: 'Docs',
    url: 'https://docs.example.com',
    favicon: 'https://docs.example.com/favicon.ico',
  }

  const attachments = buildTabAttachments([pageReference])
  assert.deepEqual(pageReferencesFromTabAttachments(attachments), [pageReference])
})

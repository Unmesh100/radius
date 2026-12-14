import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { buildSkillMentionContent } from '../../src/renderer/features/chat/input/browser-shell-skill-command.ts'
import { extractMentionContextsFromJSON } from '../../src/renderer/features/chat/input/browser-shell-mention-context.ts'

function readRadiusSource(relativePath: string): string {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8')
}

function cssRule(source: string, selector: string): string {
  const start = source.indexOf(selector)
  assert.notEqual(start, -1)
  const open = source.indexOf('{', start)
  const close = source.indexOf('}', open)
  assert.notEqual(open, -1)
  assert.notEqual(close, -1)
  return source.slice(open + 1, close)
}

test('browser-shell skill slash command inserts a real mention node payload', () => {
  assert.deepEqual(buildSkillMentionContent({ id: 'visual-debug' }), {
    type: 'mention',
    attrs: {
      id: 'visual-debug',
      label: 'visual-debug',
      mentionSuggestionChar: '/',
      path: 'skill',
      commandId: 'visual-debug',
    },
  })
})

test('browser-shell mention extraction includes skill mention nodes', () => {
  const contexts = extractMentionContextsFromJSON({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'mention',
            attrs: {
              id: 'svg-animations',
              label: '/svg-animations',
              path: 'skill',
              commandId: 'svg-animations',
            },
          },
        ],
      },
    ],
  })

  assert.equal(contexts.length, 1)
  assert.equal(contexts[0]?.id, 'svg-animations')
  assert.equal(contexts[0]?.label, '/svg-animations')
  assert.equal(contexts[0]?.path, 'skill')
  assert.equal(contexts[0]?.commandId, 'svg-animations')
  assert.equal(contexts[0]?.kind, 'skill')
  assert.equal(contexts[0]?.startLine, undefined)
  assert.equal(contexts[0]?.endLine, undefined)
})

test('browser-shell mention extraction keeps legacy slashCommand compatibility', () => {
  const contexts = extractMentionContextsFromJSON({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'slashCommand',
            attrs: {
              id: 'legacy-skill',
              label: 'legacy-skill',
              path: 'skill',
              commandId: 'legacy-skill',
            },
          },
        ],
      },
    ],
  })

  assert.equal(contexts.length, 1)
  assert.equal(contexts[0]?.path, 'skill')
  assert.equal(contexts[0]?.commandId, 'legacy-skill')
})

test('browser-shell file and skill mentions stay blue while tab mentions stay muted', () => {
  const mentionNodeSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-mention-node.tsx',
  )
  const stylesSource = readRadiusSource('src/renderer/shared/styles/browser-shell.css')

  assert.match(
    mentionNodeSource,
    /browser-shell-skill-mention text-\[var\(--chat-browser-link\)\]/,
  )
  assert.match(
    mentionNodeSource,
    /browser-shell-file-mention text-\[var\(--chat-browser-link\)\]/,
  )
  assert.match(
    mentionNodeSource,
    /browser-shell-tab-mention text-\[var\(--chat-toolbar-icon\)\]/,
  )
  assert.match(
    mentionNodeSource,
    /groupedMentionClassName = .*text-\[var\(--chat-browser-link\)\]/,
  )

  const skillMentionRule = cssRule(
    stylesSource,
    '.ProseMirror .mention.browser-shell-skill-mention {',
  )

  assert.match(skillMentionRule, /color: var\(--chat-browser-link\);/)
  assert.doesNotMatch(skillMentionRule, /#007aff|#4da2ff/)
  const tabMentionRule = cssRule(
    stylesSource,
    '.ProseMirror .mention.browser-shell-tab-mention {',
  )
  assert.match(tabMentionRule, /color: var\(--chat-toolbar-icon\);/)
  assert.deepEqual(
    [...stylesSource.matchAll(/--chat-browser-link:\s*([^;]+);/g)].map((match) => match[1]),
    ['#339CFF', '#339CFF', '#339CFF'],
  )
})

test('browser-shell file and skill mentions share one baseline-aligned token layout', () => {
  const mentionNodeSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-mention-node.tsx',
  )
  const stylesSource = readRadiusSource('src/renderer/shared/styles/browser-shell.css')
  const inlineMentionRule = cssRule(
    stylesSource,
    '.ProseMirror .mention.browser-shell-inline-mention {',
  )
  const inlineMentionButtonRule = cssRule(
    stylesSource,
    '.ProseMirror .mention.browser-shell-inline-mention > button {',
  )
  const inlineMentionTextRule = cssRule(
    stylesSource,
    '.ProseMirror .mention.browser-shell-inline-mention .browser-shell-mention-text {',
  )
  const tabMentionButtonRule = cssRule(
    stylesSource,
    '.ProseMirror .mention.browser-shell-tab-mention > button {',
  )

  assert.match(mentionNodeSource, /skillClassName = `\$\{inlineMentionClassName\} browser-shell-skill-mention/)
  assert.match(mentionNodeSource, /className="browser-shell-mention-label min-w-0"/)
  assert.match(inlineMentionRule, /display: inline-flex !important;/)
  assert.match(inlineMentionRule, /align-items: baseline;/)
  assert.match(inlineMentionRule, /vertical-align: baseline;/)
  assert.match(inlineMentionRule, /transform: none;/)
  assert.match(inlineMentionRule, /font-weight: inherit !important;/)
  assert.doesNotMatch(mentionNodeSource, /browser-shell-inline-mention[^'\n]*font-medium/)
  assert.match(mentionNodeSource, /const \[isShimmering, setIsShimmering\] = React\.useState\(shimmer\)/)
  assert.match(mentionNodeSource, /onAnimationEnd=\{isShimmering \? \(\) => setIsShimmering\(false\)/)
  assert.match(inlineMentionButtonRule, /align-self: center;/)
  assert.match(inlineMentionButtonRule, /flex: 0 0 0\.875rem;/)
  assert.match(inlineMentionButtonRule, /transform: none;/)
  assert.match(tabMentionButtonRule, /flex: 0 0 1rem;/)
  assert.match(tabMentionButtonRule, /width: 1rem !important;/)
  assert.match(tabMentionButtonRule, /height: 1rem !important;/)
  assert.match(inlineMentionTextRule, /transform: none;/)
  assert.doesNotMatch(stylesSource, /browser-shell-skill-mention button\s*\{/)
})

test('browser-shell file mentions reuse the shared path icon in the menu and mention chip', () => {
  const fileIconSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-file-icon.tsx',
  )
  const mentionNodeSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-mention-node.tsx',
  )
  const mentionSuggestionSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-tab-mention-suggestion.tsx',
  )

  assert.match(fileIconSource, /<ChatPathIcon path=\{path\} className=\{className\}/)
  assert.match(mentionNodeSource, /<BrowserShellFileIcon path=\{attrs\.path \?\? attrs\.id \?\? label\} \/>/)
  assert.match(mentionSuggestionSource, /<BrowserShellFileIcon path=\{file\.path\} \/>/)
})

test('browser-shell skill menu preserves the last hovered selection after mouse leave', () => {
  const suggestionMenuSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-suggestion-menu.tsx',
  )

  assert.match(suggestionMenuSource, /onMouseEnter=\{\(\) => \{/)
  assert.match(suggestionMenuSource, /setSelectedIndex\(index\)/)
  assert.match(suggestionMenuSource, /emitSelectedItemChange\(index\)/)
  assert.doesNotMatch(suggestionMenuSource, /onMouseLeave=\{\(\) => setSelectedIndex\(0\)\}/)
})

test('browser-shell suggestion menu routes Tab through the TipTap suggestion lifecycle', () => {
  const suggestionMenuSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-suggestion-menu.tsx',
  )

  assert.match(suggestionMenuSource, /const handleMenuKeyDown = React\.useCallback/)
  assert.match(suggestionMenuSource, /event\.key === 'Enter' \|\| event\.key === 'Tab'/)
  assert.doesNotMatch(suggestionMenuSource, /document\.addEventListener\('keydown'/)
  assert.doesNotMatch(suggestionMenuSource, /document\.removeEventListener\('keydown'/)
  assert.match(suggestionMenuSource, /onKeyDown: \(\{ event \}: \{ event: KeyboardEvent \}\) => handleMenuKeyDown\(event\)/)
})

test('browser-shell suggestion portals ignore stale TipTap render callbacks', () => {
  const suggestionUtilsSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-suggestion-utils.ts',
  )
  const skillSuggestionSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-skill-suggestion.tsx',
  )
  const tabMentionSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-tab-mention-suggestion.tsx',
  )

  assert.match(suggestionUtilsSource, /export function getSuggestionPluginState/)
  assert.match(suggestionUtilsSource, /export function isCurrentSuggestionState/)
  assert.match(skillSuggestionSource, /getSuggestionPluginState\(props, browserShellSkillSuggestionPluginKey\)/)
  assert.match(tabMentionSource, /getSuggestionPluginState\(props, browserTabMentionPluginKey\)/)

  const skillGuardIndex = skillSuggestionSource.indexOf('if (!isCurrentSuggestionState(props, suggestionState))')
  const skillAppendIndex = skillSuggestionSource.indexOf('document.body.appendChild(component.element)')
  const tabGuardIndex = tabMentionSource.indexOf('if (!isCurrentSuggestionState(props, suggestionState))')
  const tabAppendIndex = tabMentionSource.indexOf('document.body.appendChild(component.element)')

  assert.ok(skillGuardIndex >= 0 && skillAppendIndex > skillGuardIndex)
  assert.ok(tabGuardIndex >= 0 && tabAppendIndex > tabGuardIndex)
})

test('browser-shell empty skill suggestions can submit as literal text', () => {
  const skillSuggestionSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-skill-suggestion.tsx',
  )
  const internalChatSource = readChatPageSource(
    'use-chat-composer.tsx', 'chat-editor-content.ts', 'use-chat-attachments.tsx',
  )
  const newtabSource = readRadiusSource('src/renderer/internal-pages/newtab/NewTab.tsx')

  assert.match(skillSuggestionSource, /export function isBrowserShellSkillSuggestionSendBlocked/)
  assert.match(skillSuggestionSource, /return itemsSnapshot\.itemCount > 0/)
  // Disabled harness-command rows must not count toward the Enter block.
  assert.match(skillSuggestionSource, /recordSkillSuggestionItems\(editor, query, countSelectableSuggestionItems\(items\)\)/)
  assert.match(skillSuggestionSource, /recordSkillSuggestionItems\(props\.editor, props\.query, countSelectableSuggestionItems\(props\.items\)\)/)
  assert.match(internalChatSource, /return isBrowserShellSkillSuggestionSendBlocked\(editor\)/)
  assert.match(newtabSource, /isBrowserShellSkillSuggestionSendBlocked\(inputRef\.current\)/)
})

test('browser-shell composer lifecycle explicitly exits body-level suggestions', () => {
  const exitHelperSource = readRadiusSource(
    'src/renderer/features/chat/input/browser-shell-editor-suggestions.ts',
  )
  const internalChatSource = readChatPageSource(
    'use-chat-composer.tsx', 'chat-editor-content.ts', 'use-chat-attachments.tsx',
  )
  const newtabSource = readRadiusSource('src/renderer/internal-pages/newtab/NewTab.tsx')

  assert.match(exitHelperSource, /exitSuggestion\(view, browserShellSkillSuggestionPluginKey\)/)
  assert.match(exitHelperSource, /exitSuggestion\(view, browserTabMentionPluginKey\)/)

  const internalChatClearIndex = internalChatSource.indexOf('exitBrowserShellComposerSuggestions(richEditor)')
  const internalChatSetContentIndex = internalChatSource.indexOf("setContent?.('', { emitUpdate: false })")

  assert.ok(internalChatClearIndex >= 0 && internalChatSetContentIndex > internalChatClearIndex)
  assert.match(internalChatSource, /onBlur: handleComposerBlur/)
  assert.match(newtabSource, /exitBrowserShellComposerSuggestions\(editor\)/)
  assert.match(newtabSource, /onBlur=\{handleEditorBlur\}/)
  assert.doesNotMatch(newtabSource, /document\.addEventListener\('visibilitychange', exitSuggestionsIfHidden\)/)
})

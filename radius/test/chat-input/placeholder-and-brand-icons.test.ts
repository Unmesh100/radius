import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

const chatSurfacePath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/chat/use-chat-attachments.tsx',
)
const newtabPagePath = join(
  import.meta.dirname,
  '../../src/renderer/internal-pages/newtab/NewTab.tsx',
)
const extensionsPath = join(
  import.meta.dirname,
  '../../src/renderer/features/chat/input/browser-shell-chat-input-extensions.ts',
)
const brandIconsPath = join(
  import.meta.dirname,
  '../../../packages/brand-icons/src/index.tsx',
)
const tiptapPlaceholderCssPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/styles/tiptap-placeholder.css',
)
const browserShellCssPath = join(
  import.meta.dirname,
  '../../src/renderer/shared/styles/browser-shell.css',
)
const fileIconsCssPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/styles/file-icons.css',
)
const setiFontPath = join(
  import.meta.dirname,
  '../../../packages/chat-ui/src/styles/assets/seti.woff',
)
test('browser-shell chat surface no longer overrides the @ / hint placeholder', async () => {
  const source = await readFile(chatSurfacePath, 'utf8')

  // The desktop default placeholder ('Plan, @ for context, / for skills, ...')
  // must reach the editor so users see the affordance hint. The chat
  // surface previously hardcoded 'Message Radius Agent...' both as
  // the createBrowserShellChatInputExtensions argument and as the
  // <ChatInput placeholder=...> prop; both must stay gone.
  assert.doesNotMatch(source, /Message Radius Agent/)
  assert.match(
    source,
    /createBrowserShellChatInputExtensions\(\{\s*getMentionTabs:/,
    'createBrowserShellChatInputExtensions should be called without a placeholder override',
  )
})

test('createBrowserShellChatInputExtensions defaults to the desktop ghost-text placeholder', async () => {
  const source = await readFile(extensionsPath, 'utf8')

  assert.match(
    source,
    /DEFAULT_BROWSER_SHELL_CHAT_PLACEHOLDER\s*=\s*'Plan, @ for context, \/ for skills, \.\.\.'/,
  )
})

test('extension newtab keeps @ mention nodes and mention contexts in seeded chats', async () => {
  const source = await readFile(newtabPagePath, 'utf8')

  assert.match(source, /const editorExtensions = React\.useMemo\(\(\) => createBrowserShellChatInputExtensions\(/)
  assert.match(source, /extensions=\{editorExtensions\}/)
  assert.match(await readFile(extensionsPath, 'utf8'), /mentionNodeView: BrowserShellMentionNode/)
  assert.match(source, /extractMentionContextsFromJSON\(editor\.getJSON\(\)\)/)
  assert.match(source, /sendNewtabStartChat\(post,[\s\S]*mentionContexts/)
})

test('@inspector/brand-icons renders real SVG paths', async () => {
  const source = await readFile(brandIconsPath, 'utf8')

  // Browser-shell's @inspector/ui stub re-exports these glyphs; the
  // source package must carry real SVG paths rather than empty stubs.
  for (const brandName of ['Claude', 'Cursor', 'OpenAI', 'ZLM', 'Radius']) {
    const exportPattern = new RegExp(`export const ${brandName}\\s*=\\s*memo`)
    assert.match(source, exportPattern, `${brandName} export should be a memoized component`)
  }

  // Confirm SVG content is present (not the empty-svg stubs).
  assert.match(source, /<title>Cursor<\/title>/)
  assert.match(source, /<title>Claude<\/title>/)
  assert.match(source, /<title>OpenAI<\/title>/)
  assert.match(source, /<title>Radius<\/title>/)
  assert.match(source, /<title>Z\.AI<\/title>/)
})

test('shared TipTap placeholder CSS renders data-placeholder ghost text', async () => {
  const source = await readFile(tiptapPlaceholderCssPath, 'utf8')

  assert.match(source, /\.ProseMirror p\.is-editor-empty:first-child::before/)
  assert.match(source, /content:\s*attr\(data-placeholder\)/)
  assert.match(source, /color:\s*var\(--theme-fg-disabled\)/)
})

test('narrow composers release focus-hint space in the same CSS layout pass', async () => {
  const source = await readFile(join(import.meta.dirname, '../../../packages/chat-ui/src/composer/ChatInput.tsx'), 'utf8')
  const css = await readFile(join(import.meta.dirname, '../../../packages/chat-ui/src/styles/composer.css'), 'utf8')
  assert.match(source, /data-chat-composer-focus-hint-visible=\{showFocusHint \|\| undefined\}/)
  assert.doesNotMatch(source, /\[&_\.chat-input-scroll\]:pr-24/)
  assert.match(css, /container-name:\s*chat-composer/)
  assert.match(css, /@container chat-composer \(max-width: 330px\)\s*\{\s*\[data-chat-composer-focus-hint\]\s*\{\s*display: none;\s*\}\s*\[data-chat-composer-focus-hint-visible\] \.chat-input-scroll\s*\{\s*padding-inline-end: 0\.25rem;/)
  assert.match(css, /\.ProseMirror p\.is-editor-empty:first-child::before\s*\{[^}]*position: absolute;[^}]*height: auto;[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/)
})

test('browser-shell imports the shared Seti file icon CSS', async () => {
  const [browserShellCss, fileIconsCss, fontStats] = await Promise.all([
    readFile(browserShellCssPath, 'utf8'),
    readFile(fileIconsCssPath, 'utf8'),
    stat(setiFontPath),
  ])

  assert.match(
    browserShellCss,
    /@import\s+['"]@inspector\/chat-ui\/styles\/file-icons\.css['"]/,
  )
  assert.match(fileIconsCss, /font-family:\s*'seti'/)
  assert.match(fileIconsCss, /url\('\.\/assets\/seti\.woff'\)/)
  assert.ok(fontStats.size > 0)
})

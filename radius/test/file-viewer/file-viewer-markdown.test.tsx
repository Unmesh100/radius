import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from 'react'
import { Editor } from '@tiptap/core'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { FileViewerMarkdown } from '../../src/renderer/features/file-viewer/components/file-viewer-markdown'
import { markdownEditorExtensions, prepareMarkdownEditing } from '../../src/renderer/features/file-viewer/lib/file-viewer-markdown-editing'

test('Markdown previews render document structure and GFM without activating embedded content', () => {
  const content = [
    '# Release notes',
    '',
    '- [x] **Done**',
    '',
    '| Status |',
    '| --- |',
    '| Ready |',
    '',
    '[Reference](https://example.com) and [Unsafe](javascript:alert%281%29)',
    '',
    '![Diagram](https://example.com/image.png)',
    '',
    '<iframe src="https://example.com/embed"></iframe>',
  ].join('\n')
  const markup = renderToStaticMarkup(<FileViewerMarkdown content={content} truncated />)

  assert.match(markup, /<h1>Release notes<\/h1>/)
  assert.match(markup, /<strong>Done<\/strong>/)
  assert.match(markup, /<input(?=[^>]*disabled)(?=[^>]*type="checkbox")[^>]*>/)
  assert.match(markup, /<table>[\s\S]*<td>Ready<\/td>/)
  assert.match(markup, /href="https:\/\/example.com" target="_blank" rel="noopener noreferrer"/)
  assert.match(markup, /Showing the beginning of this file/)
  assert.match(markup, /Diagram/)
  assert.doesNotMatch(markup, /javascript:|<iframe|<img|image\.png/)
})

test('editing rendered Markdown preserves the source of unchanged blocks', () => {
  const original = '# Report\n\n* Keep this bullet\n* Keep [the link](https://example.com)\n\n```sh\npnpm test\n```\n'
  const draft = prepareMarkdownEditing(original)
  assert.ok(draft)
  const editor = new Editor({ element: null, extensions: markdownEditorExtensions, content: draft.document })
  try {
    assert.equal(draft.getDraft(editor.getMarkdown()), original)
    editor.commands.insertContentAt(7, { type: 'text', text: ' updated' })
    assert.equal(draft.getDraft(editor.getMarkdown()), original.replace('# Report', '# Report updated'))
  } finally {
    editor.destroy()
  }
})

test('editing rendered Markdown keeps CRLF line endings', () => {
  const original = '# Report\r\n\r\nFirst paragraph.\r\n\r\nSecond paragraph.\r\n\r\nThird paragraph.\r\n'
  const draft = prepareMarkdownEditing(original)
  assert.ok(draft)
  const editor = new Editor({ element: null, extensions: markdownEditorExtensions, content: draft.document })
  try {
    assert.equal(draft.getDraft(editor.getMarkdown()), original)
    editor.commands.insertContentAt(7, { type: 'text', text: ' updated' })
    assert.equal(draft.getDraft(editor.getMarkdown()), original.replace('# Report', '# Report updated'))
  } finally {
    editor.destroy()
  }
})

test('CRLF Markdown with wrapped paragraphs stays editable', () => {
  const original = '# Notes\r\n\r\nA paragraph that wraps\r\nonto a second line.\r\n\r\n- one\r\n- two\r\n'
  const draft = prepareMarkdownEditing(original)
  assert.ok(draft, 'CRLF line endings alone must not force source editing')
  const editor = new Editor({ element: null, extensions: markdownEditorExtensions, content: draft.document })
  try {
    assert.equal(draft.getDraft(editor.getMarkdown()), original)
    editor.commands.insertContentAt(6, { type: 'text', text: ' and todos' })
    assert.equal(draft.getDraft(editor.getMarkdown()), original.replace('# Notes', '# Notes and todos'))
  } finally {
    editor.destroy()
  }
})

test('rendered editing falls back to source when Markdown would lose content', () => {
  assert.equal(prepareMarkdownEditing('<details><summary>Notes</summary></details>'), null)
  assert.equal(prepareMarkdownEditing('![Diagram](./diagram.png)'), null)
  assert.equal(prepareMarkdownEditing('---\nlayout: article\n---\n\n# Title'), null)
  assert.ok(prepareMarkdownEditing('- [x] Done\n\n| Left | Right |\n| :--- | ---: |\n| 1 | 2 |'))
})

test('formatted Markdown exposes a handle that restores focus after leaving the editor', async () => {
  const dom = new JSDOM('<button>File</button><div id="root"></div>', {
    url: 'https://radius.test',
    pretendToBeVisual: true,
  })
  const previousWindow = globalThis.window
  const previousDocument = globalThis.document
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(dom.window.document.getElementById('root')!)
  const focusRef = React.createRef<{ focus: () => void }>()
  try {
    const { default: FileViewerMarkdownEditor } = await import('../../src/renderer/features/file-viewer/components/file-viewer-markdown-editor')
    await React.act(async () => {
      root.render(<FileViewerMarkdownEditor content="# Report" focusRef={focusRef} onChange={() => {}} />)
    })
    dom.window.document.querySelector('button')?.focus()
    assert.ok(focusRef.current)
    await React.act(async () => { focusRef.current?.focus() })
    assert.equal(dom.window.document.activeElement?.getAttribute('aria-label'), 'Markdown editor')
  } finally {
    await React.act(async () => { root.unmount() })
    // Tiptap destroys its editor on the next timer tick.
    await new Promise((resolve) => setTimeout(resolve, 0))
    dom.window.close()
    Object.assign(globalThis, { window: previousWindow, document: previousDocument, IS_REACT_ACT_ENVIRONMENT: false })
  }
})

import test from 'node:test'
import assert from 'node:assert/strict'

import { html2markdown } from '../../../src/main/lib/content-fetch/html2markdown.ts'

test('headings and paragraphs render to markdown headings + spaced paragraphs', () => {
  const html = '<html><body><h1>Hello</h1><p>World <strong>bold</strong> and <em>em</em>.</p></body></html>'
  const out = html2markdown(html)
  assert.match(out.content, /^# Hello\n\nWorld \*\*bold\*\* and \*em\*\.\n$/)
  assert.equal(out.references.length, 0)
})

test('content selectors win over generic body fallback', () => {
  const html = `
    <html>
      <body>
        <nav>menu</nav>
        <main><h2>Article</h2><p>Body text.</p></main>
        <footer>fine print</footer>
      </body>
    </html>
  `
  const out = html2markdown(html, { contentSelectors: ['main'] })
  assert.equal(out.debug.matchedSelector, 'main')
  assert.match(out.content, /^## Article\n\nBody text\.\n$/)
  assert.doesNotMatch(out.content, /menu/)
  assert.doesNotMatch(out.content, /fine print/)
})

test('reference linkStyle emits collected footnotes', () => {
  const html = '<p>See <a href="https://a.com">A</a> and <a href="https://b.com" title="B-title">B</a>.</p>'
  const out = html2markdown(html, { linkStyle: 'reference' })
  assert.match(out.content, /\[A\]\[1\]/)
  assert.match(out.content, /\[B\]\[2\]/)
  assert.match(out.content, /\[1\]: https:\/\/a\.com/)
  assert.match(out.content, /\[2\]: https:\/\/b\.com "B-title"/)
})

test('inline linkStyle keeps the href next to the anchor text', () => {
  const html = '<p>See <a href="https://a.com">A</a>.</p>'
  const out = html2markdown(html)
  assert.match(out.content, /\[A\]\(https:\/\/a\.com\)/)
})

test('script / style / svg / iframe content is dropped before parsing', () => {
  const html = `
    <html>
      <head><style>body{color:red}</style></head>
      <body>
        <script>window.x = 1</script>
        <p>Visible</p>
        <iframe src="//evil"></iframe>
        <svg><circle/></svg>
      </body>
    </html>
  `
  const out = html2markdown(html)
  assert.match(out.content, /Visible/)
  assert.doesNotMatch(out.content, /window\.x/)
  assert.doesNotMatch(out.content, /color:red/)
  assert.doesNotMatch(out.content, /circle/)
})

test('lists nest with two-space indents and list-marker continuation', () => {
  const html = `
    <ul>
      <li>Top
        <ol>
          <li>One</li>
          <li>Two</li>
        </ol>
      </li>
      <li>Bottom</li>
    </ul>
  `
  const out = html2markdown(html)
  assert.match(out.content, /^- Top/m)
  assert.match(out.content, /^ {2}1\. One/m)
  assert.match(out.content, /^ {2}2\. Two/m)
  assert.match(out.content, /^- Bottom/m)
})

test('tables become GFM markdown with a separator row', () => {
  const html = `
    <table>
      <thead><tr><th>A</th><th>B</th></tr></thead>
      <tbody><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></tbody>
    </table>
  `
  const out = html2markdown(html)
  assert.match(out.content, /\| A \| B \|/)
  assert.match(out.content, /\| --- \| --- \|/)
  assert.match(out.content, /\| 1 \| 2 \|/)
  assert.match(out.content, /\| 3 \| 4 \|/)
})

test('code blocks preserve language and content', () => {
  const html = '<pre><code class="language-ts">const x: number = 1</code></pre>'
  const out = html2markdown(html)
  assert.match(out.content, /^```ts\nconst x: number = 1\n```/m)
})

test('code blocks preserve newlines, indentation, and nested text verbatim', () => {
  const html = '<pre><code class="language-ts">function a() {\n  if (ready) {\n    return 1\n  }\n\n  return 2\n}</code></pre>'
  const out = html2markdown(html)
  assert.match(
    out.content,
    /^```ts\nfunction a\(\) \{\n  if \(ready\) \{\n    return 1\n  \}\n\n  return 2\n\}\n```/m,
  )
})

test('code blocks preserve spacing and line breaks in nested inline elements', () => {
  const html = '<pre><code><span>a  b</span>   <b>bold</b>\n  next line<br>last line</code></pre>'
  const out = html2markdown(html)
  assert.match(out.content, /^```\na  b   bold\n  next line\nlast line\n```/m)
})

test('blockquotes render with > prefix', () => {
  const html = '<blockquote><p>One</p><p>Two</p></blockquote>'
  const out = html2markdown(html)
  assert.match(out.content, /^> One/m)
  assert.match(out.content, /^> Two/m)
})

test('meta tags are collected from <head>', () => {
  const html = `
    <html>
      <head>
        <meta name="description" content="hi"/>
        <meta property="og:title" content="Page"/>
      </head>
      <body><p>x</p></body>
    </html>
  `
  const out = html2markdown(html)
  assert.equal(out.metaTags['description'], 'hi')
  assert.equal(out.metaTags['og:title'], 'Page')
})

test('roleSelector via XPath-flavored selector matches', () => {
  const html = `
    <body>
      <div role="article"><p>Article body</p></div>
      <div>Other</div>
    </body>
  `
  const out = html2markdown(html, { contentSelectors: ["//*[@role='article']"] })
  assert.match(out.content, /Article body/)
  assert.doesNotMatch(out.content, /Other/)
})

test('urlTransform mutates link/image hrefs deterministically', () => {
  const html = '<p><a href="https://a.com/?utm_x=1">A</a></p>'
  const out = html2markdown(html, {
    urlTransform: (url) => url.replace(/\?.*$/, ''),
  })
  assert.match(out.content, /\[A\]\(https:\/\/a\.com\/\)/)
})

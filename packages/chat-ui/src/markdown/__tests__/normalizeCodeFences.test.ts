import { describe, expect, it } from 'vitest'
import { normalizeCodeFences } from '../normalizeCodeFences'

describe('normalizeCodeFences', () => {
  it.each([
    ['an ordered list item', '1. Install deps:\n   ```bash\n   pnpm install\n   ```\n'],
    ['a bullet list item', '- Example:\n  ```ts\n  const x = 1\n  ```\n'],
    ['a list marker on the fence line', '- ```ts\n  const x = 1\n  ```\n'],
    ['a blockquote', '> ```js\n> foo()\n> ```\n'],
    ['a list inside a blockquote', '> 1. Step:\n>    ```sh\n>    make\n>    ```\n'],
    ['a tab-indented list item', '-\tStep:\n\t```sh\n\tmake\n\t```\n'],
  ])('keeps fences nested in %s in place', (_container, markdown) => {
    expect(normalizeCodeFences(markdown)).toBe(markdown)
  })

  it('keeps code blocks inside consecutive list items', () => {
    const markdown = '1. Install:\n   ```bash\n   pnpm install\n   ```\n2. Run:\n   ```bash\n   pnpm dev\n   ```\n'
    const lines = normalizeCodeFences(markdown).split('\n')

    expect(lines.filter((line) => line.includes('```'))).toEqual([
      '   ```bash',
      '   ```',
      '   ```bash',
      '   ```',
    ])
    expect(lines).toContain('   pnpm install')
    expect(lines).toContain('   pnpm dev')
  })

  it('still moves fences glued to prose onto their own line', () => {
    expect(normalizeCodeFences('Here is code:```ts\nconst a = 1\n```')).toBe(
      'Here is code:\n```ts\nconst a = 1\n```',
    )
    expect(normalizeCodeFences('1. Run this:```sh\nmake\n```')).toBe('1. Run this:\n```sh\nmake\n```')
  })

  it('still splits a code-reference fence glued to prose', () => {
    expect(normalizeCodeFences('See```12:20:src/my file.ts\nconst a = 1\n```')).toBe(
      'See\n```12:20:src/my%20file.ts\nconst a = 1\n```',
    )
  })

  it('does not split the closing backticks of an inline triple-backtick span', () => {
    // A line starting with "```fences" would open a block that swallows the rest of the message.
    expect(normalizeCodeFences('Wrap code in ```fences``` like this.')).toContain('```fences``` like this.')
  })

  it.each([
    ['Python', '```Python\nprint(1)\n```'],
    ['JSON', '```JSON\n{}\n```'],
    ['Mermaid', '```Mermaid\ngraph TD\n```'],
    ['Bash', '```Bash\nls\n```'],
    ['capitalised prose content', '```\nHello world\n```'],
  ])('leaves a fence with %s opening content unchanged', (_name, markdown) => {
    expect(normalizeCodeFences(markdown)).toBe(markdown)
  })

  it('still splits prose glued right after a closing fence', () => {
    expect(normalizeCodeFences('```\nx\n```Then more text')).toBe('```\nx\n```\n\nThen more text')
    expect(normalizeCodeFences('```Python\nx\n```Next step')).toBe('```Python\nx\n```\n\nNext step')
  })

  it('keeps a shorter fence inside a longer one as code', () => {
    const markdown = '````md\n```Python\nx\n```\n````'
    expect(normalizeCodeFences(markdown)).toBe(markdown)
  })

  it('keeps a capitalised tag on a block opened after a closed one', () => {
    const markdown = '```ts\nx\n```\n\n```Python\nprint(1)\n```'
    expect(normalizeCodeFences(markdown)).toBe(markdown)
  })

  it('keeps a capitalised tag on an indented fence inside a list item', () => {
    const markdown = '- step\n  ```Python\n  x\n  ```'
    expect(normalizeCodeFences(markdown)).toBe(markdown)
  })

  it('keeps a bare 3-backtick fence inside a 4-backtick fence unchanged', () => {
    const markdown = '````md\n```\n````'
    expect(normalizeCodeFences(markdown)).toBe(markdown)
  })

  it('splits prose glued after a closing fence in CRLF text', () => {
    expect(normalizeCodeFences('```ts\r\nx\r\n```Then more\r\n')).toBe('```ts\r\nx\r\n```\n\nThen more\r\n')
  })

  it('keeps a capitalised tag in CRLF text unchanged', () => {
    const markdown = '```Python\r\nx\r\n```'
    expect(normalizeCodeFences(markdown)).toBe(markdown)
  })
})

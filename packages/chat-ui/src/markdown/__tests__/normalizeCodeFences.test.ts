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
})

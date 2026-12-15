import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

const repoRoot = resolve(import.meta.dirname, '../..')

const faviconContracts = [
  {
    page: 'chat',
    declaration: /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/favicon\.svg" \/>/,
    assetPath: 'assets/favicon.svg',
    description: 'the transparent startup favicon',
  },
  {
    page: 'newtab',
    declaration: /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/favicon\.svg" \/>/,
    assetPath: 'assets/favicon.svg',
    description: 'the transparent startup favicon',
  },
  {
    page: 'diffs',
    declaration: /<link rel="icon" type="image\/png" sizes="36x36" href="\.\/assets\/favicon\.png" \/>/,
    assetPath: 'assets/favicon.png',
    description: 'the diffs favicon asset',
  },
  {
    page: 'project-settings',
    declaration: /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/favicon\.svg" \/>/,
    assetPath: 'assets/favicon.svg',
    description: 'the Lucide Settings favicon asset',
  },
] as const

for (const { page, declaration, assetPath, description } of faviconContracts) {
  test(`${page} internal page declares ${description}`, () => {
    const pageRoot = resolve(repoRoot, 'src/renderer/internal-pages', page)
    const html = readFileSync(resolve(pageRoot, 'index.html'), 'utf8')

    assert.match(html, declaration)
    if (page === 'chat' || page === 'newtab') {
      assert.match(readFileSync(resolve(pageRoot, assetPath), 'utf8').trim(), /^<svg [^>]+\/>$/)
    }
    assert.equal(existsSync(resolve(pageRoot, assetPath)), true)
  })
}

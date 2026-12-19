import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(
  new URL('../../src/main/lib/text-context-menu.ts', import.meta.url),
  'utf8',
)

test('page context menus retain the originating frame for edit commands', () => {
  assert.match(
    source,
    /menu\.popup\(\{[\s\S]*?frame: params\.frame,[\s\S]*?\}\)/,
  )
})

test('page context menus keep link and image clipboard actions', () => {
  assert.match(source, /import \{ electronClipboard \} from '\.\/electron-clipboard\.ts'/)
  assert.match(source, /label: t\('contextMenu\.text\.copyLink'\),[\s\S]*?void electronClipboard\.writeText\(linkURL\)\.catch\(/)
  assert.match(source, /label: t\('contextMenu\.text\.copyImage'\),[\s\S]*?copyImageAt\.call\(wc, params\.x, params\.y\)/)
  assert.match(source, /label: t\('contextMenu\.text\.copyImageAddress'\),[\s\S]*?void electronClipboard\.writeText\(srcURL\)\.catch\(/)
})

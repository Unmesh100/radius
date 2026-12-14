import { readFileSync } from 'node:fs'

// Cross-module source contracts must name the parts of the page they cover.
export function readChatPageSource(...files: string[]): string {
  return files.map(file => readFileSync(
    new URL('../../src/renderer/internal-pages/chat/' + file, import.meta.url), 'utf8',
  )).join('\n')
}

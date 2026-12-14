import { resolveExtensions } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { Markdown, MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import { diffArrays } from 'diff'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export const markdownEditorExtensions = [
  StarterKit.configure({
    link: { openOnClick: false },
    trailingNode: false,
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { renderWrapper: true } }),
  Markdown,
]

const markdown = new MarkdownManager({ extensions: resolveExtensions(markdownEditorExtensions) })
const parser = unified().use(remarkParse).use(remarkGfm)

function readMarkdown(source: string) {
  let unsafeToLoad = /^\uFEFF?(---|\+\+\+)\r?\n[\s\S]*?(?<=\n)\1[\t ]*(?:\r?\n|$)/u.test(source)
  const blocks = parser.parse(source).children.map((node) => ({
    start: node.position?.start.offset ?? 0,
    end: node.position?.end.offset ?? 0,
    signature: JSON.stringify(node, (key, value) => {
      if (key === 'type' && value === 'html') unsafeToLoad = true
      return key === 'position' || key === 'spread' ? undefined : value
    }),
  }))
  return { blocks, unsafeToLoad }
}

export function prepareMarkdownEditing(source: string) {
  // The editor serializes Markdown with \n. Edit a file that uses CRLF throughout
  // as LF and restore CRLF in the draft, so a saved edit does not mix line endings
  // and a \r inside a wrapped paragraph does not block rendered editing.
  const crlf = source.includes('\r\n') && !/(?<!\r)\n/u.test(source)
  if (!crlf) return prepareLfMarkdownEditing(source)
  const editing = prepareLfMarkdownEditing(source.replace(/\r\n/gu, '\n'))
  return editing && {
    document: editing.document,
    getDraft: (serialized: string) => editing.getDraft(serialized).replace(/\n/gu, '\r\n'),
  }
}

function prepareLfMarkdownEditing(source: string) {
  try {
    const original = readMarkdown(source)
    if (original.unsafeToLoad) return null
    const document = markdown.parse(source)
    const baseline = markdown.serialize(document)
    const originalSignatures = original.blocks.map((block) => block.signature)
    const baselineSignatures = readMarkdown(baseline).blocks.map((block) => block.signature)
    if (
      originalSignatures.length !== baselineSignatures.length
      || originalSignatures.some((signature, index) => signature !== baselineSignatures[index])
    ) return null

    return {
      document,
      getDraft(serialized: string): string {
        if (serialized === baseline) return source

        // Keep untouched blocks byte-for-byte so a prose edit doesn't reformat the whole file.
        const nextBlocks = readMarkdown(serialized).blocks
        const nextSignatures = nextBlocks.map((block) => block.signature)
        const changes = diffArrays(originalSignatures, nextSignatures, { maxEditLength: 200 })
        if (!changes || !nextBlocks.length) return serialized

        const parts: string[] = []
        let originalIndex = 0
        let nextIndex = 0
        let end = 0
        for (const change of changes) {
          const count = change.value.length
          if (change.removed) {
            originalIndex += count
            continue
          }
          const first = nextBlocks[nextIndex]
          const last = nextBlocks[nextIndex + count - 1]
          parts.push(serialized.slice(end, first.start))
          if (change.added) {
            parts.push(serialized.slice(first.start, last.end))
          } else {
            parts.push(source.slice(original.blocks[originalIndex].start, original.blocks[originalIndex + count - 1].end))
            originalIndex += count
          }
          end = last.end
          nextIndex += count
        }
        const trailingWhitespace = source.slice(original.blocks.at(-1)?.end ?? 0)
        parts.push(original.blocks.length ? trailingWhitespace : serialized.slice(end))
        const draft = parts.join('')
        // Old spelling or spacing can have a different meaning beside a newly inserted block.
        const draftBlocks = readMarkdown(draft).blocks
        return draftBlocks.length === nextSignatures.length
          && draftBlocks.every((block, index) => block.signature === nextSignatures[index]) ? draft : serialized
      },
    }
  } catch {
    return null
  }
}

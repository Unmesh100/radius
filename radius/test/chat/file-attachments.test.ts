import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { buildAttachedFilesPromptBlock, prepareFileAttachmentsForAgent } from '../../src/main/lib/chat/file-attachment-processing.ts'
import { chatSteerBlockReason } from '../../src/renderer/features/chat/host/chat-steer-policy.ts'

// Electron's Node entry point has no named exports; STL preparation uses only fs.
const require = createRequire(import.meta.url)
const { createChatFileAttachmentFromPath } = require('../../src/main/lib/chat/image-attachments.ts') as typeof import('../../src/main/lib/chat/image-attachments.ts')

const asciiStl = Buffer.from([
  'solid part',
  'facet normal 0 0 1',
  'outer loop',
  'vertex 0 0 0',
  'vertex 1 0 0',
  'vertex 0 1 0',
  'endloop',
  'endfacet',
  'endsolid part',
].join('\n'))
const binaryStl = Buffer.alloc(134)
binaryStl.writeUInt32LE(1, 80)
binaryStl.writeFloatLE(1, 92)
binaryStl.writeFloatLE(1, 108)
binaryStl.writeFloatLE(1, 124)

for (const [encoding, bytes] of [['ascii', asciiStl], ['binary', binaryStl]] as const) {
  test(`${encoding} STL attachments preserve raw bytes without text extraction`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'radius-stl-attachment-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const filePath = join(root, 'part.STL')
    await writeFile(filePath, bytes)

    const attachment = await createChatFileAttachmentFromPath(filePath)
    assert.ok(attachment)
    assert.equal(attachment.attachmentKind, 'model')
    assert.equal(attachment.mimeType, 'model/stl')
    assert.equal(attachment.absolutePath, filePath)
    assert.equal(attachment.size, bytes.length)
    assert.equal(attachment.dataUrl, undefined)
    assert.equal(chatSteerBlockReason({ attachments: [attachment] }), null)

    const prepared = await prepareFileAttachmentsForAgent([attachment])
    assert.equal(prepared.files[0]?.filePath, filePath)
    assert.equal(prepared.files[0]?.extraction?.text, undefined)
    assert.equal(prepared.ignoredCount, 0)
    assert.deepEqual(await readFile(filePath), bytes)

    const inline = await prepareFileAttachmentsForAgent([{
      ...attachment,
      absolutePath: undefined,
      dataUrl: `data:model/stl;base64,${bytes.toString('base64')}`,
    }])
    const materializedPath = inline.files[0]?.filePath
    assert.ok(materializedPath)
    t.after(() => rm(dirname(materializedPath), { recursive: true, force: true }))
    assert.equal(inline.files[0]?.extraction?.text, undefined)
    assert.deepEqual(await readFile(materializedPath), bytes)
  })
}

test('attached-files prompt block promotes sizes to the next unit after rounding', () => {
  const sizeLine = (size: number) => {
    const block = buildAttachedFilesPromptBlock([{
      attachment: { originalName: 'a.bin', size },
      kind: 'file',
      label: 'file',
    }] as unknown as Parameters<typeof buildAttachedFilesPromptBlock>[0])
    return block?.split('\n').find(line => line.startsWith('- size:'))
  }
  assert.equal(sizeLine(1023), '- size: 1023 B')
  assert.equal(sizeLine(1048524), '- size: 1023.9 KB')
  assert.equal(sizeLine(1048575), '- size: 1.0 MB')
  assert.equal(sizeLine(1048576), '- size: 1.0 MB')
})

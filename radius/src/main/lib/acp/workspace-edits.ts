import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { ToolCallUpdate } from '@agentclientprotocol/sdk'

const MAX_EDIT_PATHS = 256

async function canonicalEditPath(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
  }
  // A broken symlink is different from a file the edit is about to create.
  try {
    await lstat(path)
    return null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
  }
  const parent = dirname(path)
  if (parent === path) return null
  const canonicalParent = await canonicalEditPath(parent)
  return canonicalParent && resolve(canonicalParent, basename(path))
}

function reportedPaths(tool: ToolCallUpdate): unknown[] {
  const raw = tool.rawInput
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : undefined
  return [
    ...(tool.locations?.map(location => location.path) ?? []),
    ...(tool.content?.flatMap(item => {
      if (item.type === 'content' || item.type === 'terminal') return []
      if (item.type !== 'diff') return [undefined]
      const changes = 'changes' in item ? item.changes : undefined
      if (changes == null) return [item.path]
      if (!Array.isArray(changes) || !changes.length) return [undefined]
      return [
        ...(item.path == null ? [] : [item.path]),
        ...changes.flatMap((change: unknown) => {
          if (!change || typeof change !== 'object' || !('operation' in change) || !('path' in change)) return [undefined]
          if (change.operation === 'move') return ['oldPath' in change ? change.oldPath : undefined, change.path]
          if (change.operation === 'add' || change.operation === 'update' || change.operation === 'delete') return [change.path]
          return [undefined]
        }),
      ]
    }) ?? []),
    ...['path', 'filePath', 'file_path'].flatMap(key => input?.[key] == null ? [] : [input[key]]),
  ]
}

export async function acpEditStaysInWorkspace(
  cwd: string,
  requested: ToolCallUpdate,
  tracked?: ToolCallUpdate,
): Promise<boolean> {
  const kind = requested.kind ?? tracked?.kind
  if (requested.kind && tracked?.kind && requested.kind !== tracked.kind) return false
  if (kind !== 'edit' && kind !== 'delete' && kind !== 'move') return false
  const paths = new Set([...reportedPaths(requested), ...(tracked ? reportedPaths(tracked) : [])])
  // A move must describe both endpoints before it can be approved automatically.
  if (paths.size < (kind === 'move' ? 2 : 1) || paths.size > MAX_EDIT_PATHS) return false
  const root = await realpath(cwd).catch(() => null)
  if (!root) return false
  for (const path of paths) {
    if (typeof path !== 'string' || !path.trim() || path.includes('\0') || path.includes('\\') || path.split(sep).includes('..')
      || (!isAbsolute(path) && (path.startsWith('~') || /^[A-Za-z][\w+.-]*:/.test(path)))) return false
    const target = await canonicalEditPath(resolve(cwd, path))
    if (!target) return false
    const fromRoot = relative(root, target)
    if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) return false
  }
  return true
}

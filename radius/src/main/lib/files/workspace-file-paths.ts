import { isAbsolute, relative, resolve } from 'node:path'

/** Normalize only path separators and a relative `./` prefix; filenames are otherwise opaque. */
export function normalizeWorkspaceFileRelativePath(value: string): string {
  const withSlashes = process.platform === 'win32' ? value.replace(/\\/gu, '/') : value
  return withSlashes.replace(/^\.\/+/u, '').replace(/^\/+/u, '')
}

export function isRelativeWorkspaceFilePath(path: string): boolean {
  return Boolean(path) && path !== '..' && !path.startsWith('../') && !isAbsolute(path)
}

export function relativeWorkspaceFilePath(rootPath: string, filePath: string): string | null {
  const normalized = normalizeWorkspaceFileRelativePath(relative(rootPath, filePath))
  return isRelativeWorkspaceFilePath(normalized) ? normalized : null
}

export function workspaceFileAbsolutePath(rootPath: string, relativePath: string): string | null {
  const normalized = normalizeWorkspaceFileRelativePath(relativePath)
  return normalized ? resolve(rootPath, normalized) : null
}

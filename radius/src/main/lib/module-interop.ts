/**
 * Under the node:test tsx loader and in the bundled worker, a CommonJS
 * package's namespace import can hold its real exports on `default`. Returns
 * those exports when present, else the namespace itself.
 */
export function unwrapModuleNamespace<T extends object>(module: T): T {
  const defaultExport = Reflect.get(module, 'default')
  return defaultExport && typeof defaultExport === 'object' ? defaultExport as T : module
}

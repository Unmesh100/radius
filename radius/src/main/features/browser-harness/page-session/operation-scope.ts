import { recordBrowserMetric } from '../telemetry/scope.ts'
import { AsyncLocalStorage } from 'node:async_hooks'

export class BrowserOperationCanceledError extends Error {
  readonly code = 'BROWSER_OPERATION_CANCELED'
}

export function isBrowserOperationCanceledError(error: unknown): boolean {
  if (error instanceof BrowserOperationCanceledError) return true
  if (!error || typeof error !== 'object') return false
  try {
    const record = error as { code?: unknown; message?: unknown }
    if (record.code === 'BROWSER_OPERATION_CANCELED') return true
    const message = typeof record.message === 'string' ? record.message : ''
    return /browser_run cell ended\b|browser_run timed out after \d+ms\.|Browser input scope ended|^.+ (?:timed out after \d+ms\. Pending input was canceled before dispatch\.|ended; further input is canceled\.)$/.test(message)
  } catch {
    return false
  }
}

/** Authority follows async continuations, including locators saved between cells. */
type OperationScope = { assertActive: () => void; onDispatch?: (method: string) => void }
const activeOperation = new AsyncLocalStorage<OperationScope>()

export function assertBrowserOperationActive(): void {
  try { activeOperation.getStore()?.assertActive() } catch (error) {
    recordBrowserMetric('late_effects_blocked')
    throw error
  }
}

export function noteBrowserInputDispatch(method: string): void {
  try { assertBrowserOperationActive() } catch (error) {
    recordBrowserMetric('late_input_blocked')
    throw error
  }
  recordBrowserMetric('input_dispatches')
  activeOperation.getStore()?.onDispatch?.(method)
}

export function runWithBrowserOperation<T>(scope: OperationScope, run: () => T): T {
  const parent = activeOperation.getStore()
  return activeOperation.run({
    assertActive: () => { parent?.assertActive(); scope.assertActive() },
    onDispatch: (method) => { parent?.onDispatch?.(method); scope.onDispatch?.(method) },
  }, run)
}

/** Unlike Promise.race alone, a timeout revokes the operation's input authority. */
export async function withBrowserOperationTimeout<T>(run: () => Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let ended: Error | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let dispatched = false
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      ended = new BrowserOperationCanceledError(`${label} timed out after ${timeoutMs}ms. ` + (dispatched
        ? 'Input was already dispatched and completion is uncertain. Observe the page before retrying; do not repeat the action blindly.'
        : 'Pending input was canceled before dispatch.'))
      reject(ended)
    }, timeoutMs)
  })
  try {
    return await Promise.race([runWithBrowserOperation({
      assertActive: () => { if (ended) throw ended },
      onDispatch: () => { dispatched = true },
    }, run), timeout])
  } finally {
    if (timer) clearTimeout(timer)
    ended ??= new BrowserOperationCanceledError(`${label} ended; further input is canceled.`)
  }
}

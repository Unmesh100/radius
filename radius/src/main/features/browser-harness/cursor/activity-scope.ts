import { AsyncLocalStorage } from 'node:async_hooks'
import { BrowserOperationCanceledError } from '../page-session/operation-scope.ts'

export type BrowserCursorActivity = {
  action: 'move' | 'click' | 'drag' | 'scroll' | 'type' | 'read' | 'navigate'
  point?: { x: number; y: number }
  pressed?: boolean
  waitForArrival?: boolean
  animateMovement?: boolean
}

type ActivityScope = {
  active: boolean
  publish: (targetId: number, activity: BrowserCursorActivity) => unknown
  validateInput?: (targetId?: number) => void
  shouldAnimateInput?: (targetId: number) => boolean
}
const activityScope = new AsyncLocalStorage<ActivityScope>()
const inputTarget = new AsyncLocalStorage<number>()

export function withBrowserInputTarget<T>(targetId: number, run: () => T): T {
  return inputTarget.run(targetId, run)
}

export function hasBrowserCursorActivityScope(): boolean { return activityScope.getStore()?.active === true }

/** Scope input to its actual tool call, even when agents operate concurrently. */
export async function withBrowserCursorActivity<T>(
  publish: ActivityScope['publish'], run: () => Promise<T>,
  validateInput?: (targetId?: number) => void,
  shouldAnimateInput?: (targetId: number) => boolean,
): Promise<T> {
  const scope = { active: true, publish, validateInput, shouldAnimateInput }
  try { return await activityScope.run(scope, run) }
  finally { scope.active = false }
}

export function validateBrowserCursorInput(targetId = inputTarget.getStore()): void {
  const scope = activityScope.getStore()
  if (scope && !scope.active) throw new BrowserOperationCanceledError('Browser input scope ended')
  scope?.validateInput?.(targetId)
}

export function shouldAnimateBrowserCursorInput(targetId: number): boolean {
  const scope = activityScope.getStore()
  if (!scope?.active) return false
  try { return scope.shouldAnimateInput?.(targetId) ?? true } catch { return false }
}

export function publishBrowserCursorActivity(targetId: number, activity: BrowserCursorActivity): void {
  const scope = activityScope.getStore()
  if (!scope?.active) return
  try { void Promise.resolve(scope.publish(targetId, activity)).catch(() => undefined) }
  catch { /* Presentation failure must not break input. */ }
}

/** Wait for visible travel, never for held-button tracking or button release. */
export async function beforeBrowserCursorInput(targetId: number, method: string, params: Record<string, unknown>): Promise<void> {
  // Read-only RPCs deliberately work without a control lease. The transport
  // also passes Runtime/DOM/Accessibility commands here; validate only input.
  if (!method.startsWith('Input.')) return
  validateBrowserCursorInput(targetId)
  const scope = activityScope.getStore()
  if (!scope?.active) return
  const mouse = method === 'Input.dispatchMouseEvent'
  const scroll = method === 'Input.synthesizeScrollGesture'
  if (!mouse && !scroll) { publishBrowserCursorInput(targetId, method, params); return }
  const x = Number(params.x), y = Number(params.y)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  const dragging = mouse && params.type === 'mouseMoved' &&
    (Number(params.buttons) > 0 || (Boolean(params.button) && params.button !== 'none'))
  const released = mouse && params.type === 'mouseReleased'
  const pressed = mouse && params.type === 'mousePressed'
  const action = scroll || params.type === 'mouseWheel' ? 'scroll' : dragging ? 'drag' : pressed || released ? 'click' : 'move'
  if (dragging || released) {
    publishBrowserCursorActivity(targetId, { action, point: { x, y }, pressed: dragging, animateMovement: false })
    return
  }
  try {
    await scope.publish(targetId, { action, point: { x, y }, pressed: false, waitForArrival: true })
  } catch { /* An unavailable overlay must not prevent browser input. */ }
  // A turn can be stopped while awaiting arrival. Validate outside the visual
  // fallback catch; revoked control must not become a delayed click.
  validateBrowserCursorInput(targetId)
  if (pressed) publishBrowserCursorActivity(targetId, { action: 'click', point: { x, y }, pressed: true })
}

/** Receives widget coordinates after viewport-emulation scaling. Never copies typed text. */
export function publishBrowserCursorInput(targetId: number, method: string, params: Record<string, unknown>): void {
  if (method === 'Input.dispatchMouseEvent') {
    const x = Number(params.x), y = Number(params.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const pressed = params.type === 'mousePressed'
    const dragging = params.type === 'mouseMoved' && params.button !== 'none' && Boolean(params.button)
    publishBrowserCursorActivity(targetId, {
      action: params.type === 'mouseWheel' ? 'scroll' : dragging ? 'drag' : params.type === 'mouseMoved' ? 'move' : 'click',
      point: { x, y }, pressed: pressed || dragging,
    })
  } else if (method === 'Input.insertText' || method === 'Input.dispatchKeyEvent') {
    publishBrowserCursorActivity(targetId, { action: 'type' })
  }
}

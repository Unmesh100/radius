import * as React from 'react'
import { getTerminalEngineState, loadTerminalEngine, subscribeTerminalEngine } from './terminal-engine'

import type {
  BrowserShellTerminalRunProjectScriptRequest,
  BrowserShellTerminalSnapshot,
  BrowserShellTerminalStartRequest,
} from '@shared/terminal/contracts'

import {
  DEFAULT_TERMINAL_COLS,
  DEFAULT_TERMINAL_ROWS,
  TERMINAL_BOTTOM_GUTTER_ROWS,
} from './terminal-constants'
import { buildRendererTerminalSessionKey } from './terminal-session-keys'
import {
  killTerminalSession,
  registerTerminalSessionOwner,
  setTerminalSessionTerminalId,
} from './terminal-session-lifecycle'
import {
  acquireRetainedTerminalView,
  applyRetainedViewSnapshot,
  buildTerminalViewRetainKey,
  flushRetainedTerminalInput,
  getRetainedTerminalView,
  isRetainedTerminalSession,
  openRetainedTerminalView,
  type RetainedTerminalView,
} from './terminal-view-retention'
import type { TerminalSize } from './terminal-types'
import { getDocumentTerminalTheme } from './terminal-theme'

interface UseTerminalViewsOptions {
  activeInstanceId: string
  allowHomeDirectory?: boolean
  /**
   * Owning browser tab for local retained-view cleanup. Internal pages without
   * a tab handle use their IPC sender or scoped host bridge for lease cleanup.
   */
  browserTabId?: number
  conversationId: string
  isOpen: boolean
  onSnapshotChange?: (snapshot: BrowserShellTerminalSnapshot | null, instanceId: string) => void
  projectLabel?: string | null
  projectPath?: string | null
  /**
   * Namespace for retained Ghostty views, e.g. 'dock' or `popout:<tabId>`.
   * Distinct surfaces showing the same session each keep their own
   * Ghostty state (they can be visible simultaneously in a split), but a
   * remounting surface reclaims its own retained view.
   */
  retentionScope: string
  scopeId: string
  automationContext?: BrowserShellTerminalStartRequest['automationContext']
}

/**
 * Binds terminal containers to retained Ghostty views. Views (and their
 * pty subscriptions) live in `terminal-view-retention` so unmounting -
 * which happens on every browser-tab switch - only detaches the DOM
 * host. Remounting reparents the same Ghostty view: scrollback, scroll
 * position, and selection survive, and no replay is needed for a
 * still-running session.
 */
export function useTerminalViews({
  activeInstanceId,
  allowHomeDirectory = false,
  browserTabId,
  conversationId,
  isOpen,
  onSnapshotChange,
  projectLabel,
  projectPath,
  retentionScope,
  scopeId,
  automationContext,
}: UseTerminalViewsOptions) {
  const engineState = React.useSyncExternalStore(subscribeTerminalEngine, getTerminalEngineState)
  React.useEffect(() => {
    // A closed dock is mounted on chat pages too. Do not allocate a Wasm heap
    // in every chat document when no terminal has ever been opened there.
    if (isOpen) void loadTerminalEngine().catch(() => {})
  }, [isOpen, activeInstanceId])
  const activeInstanceIdRef = React.useRef(activeInstanceId)
  const onSnapshotChangeRef = React.useRef(onSnapshotChange)
  const mountedContainersRef = React.useRef<Map<string, HTMLDivElement>>(new Map())
  const attachedRetainKeysRef = React.useRef<Map<string, string>>(new Map())
  const containerRefCallbacksRef = React.useRef<Map<string, (container: HTMLDivElement | null) => void>>(new Map())
  const resizePtyToFitRef = React.useRef<(instanceId: string, claimControl?: boolean) => TerminalSize>(() => ({
    cols: DEFAULT_TERMINAL_COLS,
    rows: DEFAULT_TERMINAL_ROWS,
  }))
  const startTerminalRef = React.useRef<(instanceId: string) => void>(() => {})
  const attachInstanceRef = React.useRef<(instanceId: string, container: HTMLDivElement) => void>(() => {})

  React.useEffect(() => {
    activeInstanceIdRef.current = activeInstanceId
  }, [activeInstanceId])

  React.useEffect(() => {
    onSnapshotChangeRef.current = onSnapshotChange
  }, [onSnapshotChange])

  const sessionKeyFor = React.useCallback((instanceId: string) =>
    buildRendererTerminalSessionKey({
      scopeId,
      conversationId,
      projectPath,
      terminalInstanceId: instanceId,
    }), [conversationId, projectPath, scopeId])

  const retainKeyFor = React.useCallback((instanceId: string) =>
    buildTerminalViewRetainKey(sessionKeyFor(instanceId), retentionScope), [retentionScope, sessionKeyFor])
  const retainKeyForRef = React.useRef(retainKeyFor)
  retainKeyForRef.current = retainKeyFor

  /** The view this hook last attached for the instance (keys may have moved on since). */
  const attachedViewFor = React.useCallback((instanceId: string): RetainedTerminalView | null => {
    const retainKey = attachedRetainKeysRef.current.get(instanceId)
    return retainKey ? getRetainedTerminalView(retainKey) : null
  }, [])

  const focusTerminalInstance = React.useCallback((instanceId = activeInstanceIdRef.current) => {
    const view = attachedViewFor(instanceId)
    if (engineState.status !== 'ready' || !view?.host.isConnected) return false
    view.terminal.focus()
    if (view.snapshot && view.lastSize) {
      void window.browserShell.terminal.resize({ terminalId: view.snapshot.id, ownerId: view.ownerId, claimControl: true, ...view.lastSize }).then(result => {
        if (!result.success) console.warn('[terminal] focus resize failed', result.error)
      }).catch((err) => {
        console.warn('[terminal] focus resize failed', err)
      })
    }
    return true
  }, [attachedViewFor, engineState])

  /** Paste text through Ghostty's bracketed-paste encoder and the onData → PTY path. */
  const pasteIntoTerminalInstance = React.useCallback((instanceId: string, text: string) => {
    const view = attachedViewFor(instanceId)
    if (!view) return
    view.terminal.paste(text)
    view.terminal.focus()
  }, [attachedViewFor])

  const interruptTerminalInstance = React.useCallback((instanceId = activeInstanceIdRef.current) => {
    const view = attachedViewFor(instanceId)
    const terminalId = view?.snapshot?.id
    if (!terminalId) return

    focusTerminalInstance(instanceId)
    void window.browserShell.terminal.write({ terminalId, ownerId: view.ownerId, data: '\u0003' }).then((response) => {
      if (!response.success && isRetainedTerminalSession(view, terminalId)) view.terminal.writeln(`\r\n${response.error}`)
    }).catch((err) => {
      console.warn('[terminal] interrupt write failed', err)
    })
  }, [attachedViewFor, focusTerminalInstance])

  const runProjectScriptInTerminal = React.useCallback(async (
    request: Omit<BrowserShellTerminalRunProjectScriptRequest, 'terminalId'>,
    instanceId = activeInstanceIdRef.current,
  ): Promise<void> => {
    // A wait for shell startup belongs to this view, not whichever conversation
    // later happens to reuse the same terminal instance id in this hook.
    const requestedKey = retainKeyForRef.current(instanceId)
    let requestedView = attachedViewFor(instanceId)
    startTerminalRef.current(instanceId)
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const view = attachedViewFor(instanceId)
      if (retainKeyForRef.current(instanceId) !== requestedKey || (requestedView && view !== requestedView)) {
        throw new Error('Terminal changed or closed before the project script could run.')
      }
      // The first view may still be waiting for the engine to initialize.
      requestedView ??= view
      const terminalId = view?.snapshot?.id
      if (terminalId && view.snapshot?.state === 'running') {
        const response = await window.browserShell.terminal.runProjectScript({
          ...request,
          terminalId,
        })
        if (!response.success) {
          if (attachedViewFor(instanceId) === view && isRetainedTerminalSession(view, terminalId)) {
            view.terminal.writeln(`\r\n${response.error}`)
          }
          throw new Error(response.error)
        }
        // State events are ordered with PTY output. The RPC reply may arrive
        // after a newer resize/exit event and must not roll that state back.
        return
      }
      await new Promise((resolve) => window.setTimeout(resolve, 100))
    }
    throw new Error('Terminal did not become ready in time to run the project script.')
  }, [attachedViewFor])

  const resizePtyToFit = React.useCallback((instanceId = activeInstanceIdRef.current, claimControl = false): TerminalSize => {
    const view = attachedViewFor(instanceId)
    if (!view || !view.host.isConnected || !view.host.checkVisibility({ visibilityProperty: true })) {
      return view?.lastSize ?? { cols: DEFAULT_TERMINAL_COLS, rows: DEFAULT_TERMINAL_ROWS }
    }
    const { terminal, fitAddon } = view
    let size: TerminalSize

    try {
      const proposedSize = fitAddon.proposeDimensions()
      if (!proposedSize) {
        return { cols: terminal.cols || DEFAULT_TERMINAL_COLS, rows: terminal.rows || DEFAULT_TERMINAL_ROWS }
      }
      size = { cols: Math.max(20, proposedSize.cols), rows: Math.max(4, proposedSize.rows - TERMINAL_BOTTOM_GUTTER_ROWS) }
      // Do not reflow a non-controlling view differently from the shared PTY.
      if (!view.snapshot) terminal.resize(size.cols, size.rows)
    } catch {
      return { cols: terminal.cols || DEFAULT_TERMINAL_COLS, rows: terminal.rows || DEFAULT_TERMINAL_ROWS }
    }

    const previous = view.lastSize
    view.lastSize = size

    const terminalId = view.snapshot?.id
    if (
      terminalId
      && (claimControl || !previous || previous.cols !== size.cols || previous.rows !== size.rows)
    ) {
      void window.browserShell.terminal.resize({ terminalId, ownerId: view.ownerId, claimControl, ...size }).then((response) => {
        if (!response.success && isRetainedTerminalSession(view, terminalId)) view.terminal.writeln(`\r\n${response.error}`)
        // Only the ordered state subscription changes the grid. A resize reply
        // can still describe the old grid while the PTY coalesces newer input.
      }).catch((err) => {
        console.warn('[terminal] resize failed', err)
      })
    }

    return size
  }, [attachedViewFor])
  resizePtyToFitRef.current = resizePtyToFit

  const startTerminal = React.useCallback((instanceId: string) => {
    const view = attachedViewFor(instanceId)
    const requestedProjectPath = projectPath?.trim() || null
    const canStartTerminal = Boolean(requestedProjectPath || allowHomeDirectory)
    if (!isOpen || !canStartTerminal || !view) return
    if (view.startToken) return

    const sessionKey = sessionKeyFor(instanceId)
    registerTerminalSessionOwner(sessionKey, browserTabId, {
        ownerId: view.ownerId,
        conversationId,
        scopeId,
        projectPath: requestedProjectPath,
        terminalInstanceId: instanceId,
      }, view.retainKey)
    if (
      view.startedSessionKey === sessionKey
      && view.snapshot
      && (view.snapshot.state === 'running' || view.snapshot.state === 'starting')
    ) {
      resizePtyToFit(instanceId)
      return
    }

    const token = Symbol(instanceId)
    view.startToken = token
    view.inputReady = false
    view.acceptResponses = false
    const size = resizePtyToFit(instanceId)
    view.offData?.()
    view.offData = null
    view.offState?.()
    view.offState = null
    view.startedSessionKey = null
    applyRetainedViewSnapshot(view, null)
    if (view.hasStarted) view.terminal.reset()
    view.hasStarted = true

    void window.browserShell.terminal
      .start({
        ownerId: view.ownerId,
        conversationId,
        scopeId,
        projectPath: requestedProjectPath,
        terminalInstanceId: instanceId,
        label: projectLabel ?? undefined,
        cols: size.cols,
        rows: size.rows,
        ...(automationContext ? { automationContext } : {}),
      })
      .then((response) => {
        if (!response.success) {
          const currentView = getRetainedTerminalView(buildTerminalViewRetainKey(sessionKey, retentionScope))
          if (!currentView || currentView.startToken !== token) return
          currentView.startToken = null
          currentView.pendingInput = ''
          applyRetainedViewSnapshot(currentView, null)
          currentView.terminal.writeln(`\r\n${response.error}`)
          return
        }

        if (!setTerminalSessionTerminalId(sessionKey, response.snapshot.id, view.ownerId)) {
          window.browserShell.terminal.retireReplayCursor?.(
            response.snapshot.id,
            response.replayCursorToken,
            view.ownerId,
          )
          void window.browserShell.terminal.stop({ terminalId: response.snapshot.id, ownerId: view.ownerId }).catch((err) => {
            console.warn('[terminal] superseded stop failed', err)
          })
          return
        }

        const currentView = getRetainedTerminalView(buildTerminalViewRetainKey(sessionKey, retentionScope))
        if (!currentView || currentView.startToken !== token) {
          window.browserShell.terminal.retireReplayCursor?.(
            response.snapshot.id,
            response.replayCursorToken,
            view.ownerId,
          )
          return
        }

        currentView.startedSessionKey = sessionKey
        applyRetainedViewSnapshot(currentView, response.snapshot)
        // The emulator was pristine (or reset) before start. No live data is
        // subscribed yet, so replay can be applied without a second allocation.
        currentView.acceptResponses = false
        if (response.replayData) {
          currentView.terminal.write(response.replayData)
        }
        currentView.acceptResponses = true
        currentView.offData?.()
        currentView.offState?.()
        currentView.offData = window.browserShell.terminal.onData(response.snapshot.id, (payload) => {
          currentView.terminal.enqueueOutput(payload.data)
        })
        currentView.offState = window.browserShell.terminal.onState(response.snapshot.id, (next) => {
          // Retained, detached views keep their state but no longer own this
          // hook's current surface callback. apply uses only the mounted one.
          applyRetainedViewSnapshot(currentView, next)
        })
        flushRetainedTerminalInput(currentView)
        currentView.startToken = null

        void window.browserShell.terminal.resize({
          terminalId: response.snapshot.id,
          ownerId: view.ownerId,
          ...(currentView.lastSize ?? size),
        }).catch((err) => {
          console.warn('[terminal] initial resize failed', err)
        })
      })
      .catch((err) => {
        const currentView = getRetainedTerminalView(buildTerminalViewRetainKey(sessionKey, retentionScope))
        if (!currentView || currentView.startToken !== token) return
        currentView.startToken = null
        currentView.pendingInput = ''
        applyRetainedViewSnapshot(currentView, null)
        currentView.terminal.writeln(`\r\n${err instanceof Error ? err.message : String(err)}`)
      })
  }, [
    allowHomeDirectory,
    automationContext,
    attachedViewFor,
    browserTabId,
    conversationId,
    isOpen,
    projectLabel,
    projectPath,
    resizePtyToFit,
    retentionScope,
    scopeId,
    sessionKeyFor,
  ])
  startTerminalRef.current = startTerminal

  const detachInstance = React.useCallback((instanceId: string) => {
    const retainKey = attachedRetainKeysRef.current.get(instanceId)
    attachedRetainKeysRef.current.delete(instanceId)
    if (!retainKey) return
    const view = getRetainedTerminalView(retainKey)
    if (!view) return
    view.resizeObserver?.disconnect()
    view.resizeObserver = null
    view.disposeTheme?.()
    view.disposeTheme = null
    if (view.resizeFrame !== null) cancelAnimationFrame(view.resizeFrame)
    view.resizeFrame = null
    view.terminal.setVisible(false)
    view.onSnapshotChanged = null
    view.requestLayout = null
    view.host.remove()
  }, [])

  const attachInstance = React.useCallback((instanceId: string, container: HTMLDivElement) => {
    if (engineState.status !== 'ready') {
      // Start fetching during attachment, not a later passive React effect.
      // The native tab and its container do not wait on this promise.
      if (isOpen && engineState.status === 'loading') void loadTerminalEngine().catch(() => {})
      container.textContent = engineState.status === 'failed'
        ? `Terminal unavailable: ${engineState.error}` : ''
      container.setAttribute('aria-busy', String(engineState.status === 'loading'))
      container.setAttribute('aria-label', engineState.status === 'loading' ? 'Starting terminal' : 'Terminal unavailable')
      if (engineState.status === 'failed') container.setAttribute('role', 'alert')
      else container.removeAttribute('role')
      return
    }
    container.removeAttribute('role')
    container.removeAttribute('aria-busy')
    container.removeAttribute('aria-label')
    if (!container.querySelector('.terminal-view-host')) container.textContent = ''
    const retainKey = retainKeyFor(instanceId)
    const view = acquireRetainedTerminalView(retainKey, getDocumentTerminalTheme(document))
    attachedRetainKeysRef.current.set(instanceId, retainKey)
    if (view.host.parentElement !== container) {
      container.appendChild(view.host)
    }
    openRetainedTerminalView(view, () => resizePtyToFitRef.current(instanceId, true))
    view.terminal.setVisible(isOpen && instanceId === activeInstanceIdRef.current)
    view.onSnapshotChanged = (snapshot) => {
      onSnapshotChangeRef.current?.(snapshot, instanceId)
    }
    onSnapshotChangeRef.current?.(view.snapshot, instanceId)
    view.resizeObserver?.disconnect()
    const resizeObserver = new ResizeObserver(() => {
      if (view.resizeFrame !== null) return
      view.resizeFrame = requestAnimationFrame(() => {
        view.resizeFrame = null
        resizePtyToFitRef.current(instanceId)
      })
    })
    resizeObserver.observe(container)
    view.resizeObserver = resizeObserver
    resizePtyToFitRef.current(instanceId)
    startTerminalRef.current(instanceId)
  }, [engineState, isOpen, retainKeyFor])
  attachInstanceRef.current = attachInstance

  // Conversation/project changes re-key the retained views while the
  // containers stay mounted (the dock is not keyed by project): move
  // each mounted container over to the view for the new key.
  React.useLayoutEffect(() => {
    for (const [instanceId, container] of mountedContainersRef.current) {
      if (attachedRetainKeysRef.current.get(instanceId) === retainKeyFor(instanceId)) continue
      detachInstance(instanceId)
      attachInstance(instanceId, container)
    }
  }, [attachInstance, detachInstance, retainKeyFor])

  const getTerminalContainerRef = React.useCallback((instanceId: string) => {
    const cached = containerRefCallbacksRef.current.get(instanceId)
    if (cached) return cached

    const callback = (container: HTMLDivElement | null) => {
      if (!container) {
        mountedContainersRef.current.delete(instanceId)
        detachInstance(instanceId)
        return
      }
      mountedContainersRef.current.set(instanceId, container)
      attachInstanceRef.current(instanceId, container)
    }

    containerRefCallbacksRef.current.set(instanceId, callback)
    return callback
  }, [detachInstance])

  /** Explicit terminal-tab close releases this view's lease, not sibling views. */
  const stopTerminalInstance = React.useCallback((instanceId: string) => {
    const view = attachedViewFor(instanceId)
    mountedContainersRef.current.delete(instanceId)
    containerRefCallbacksRef.current.delete(instanceId)
    attachedRetainKeysRef.current.delete(instanceId)
    if (view) killTerminalSession(sessionKeyFor(instanceId), view.ownerId)
  }, [attachedViewFor, sessionKeyFor])

  React.useEffect(() => {
    for (const [instanceId] of attachedRetainKeysRef.current) {
      attachedViewFor(instanceId)?.terminal.setVisible(isOpen && instanceId === activeInstanceId)
    }
    if (!isOpen) return
    resizePtyToFit(activeInstanceId)
  }, [activeInstanceId, attachedViewFor, isOpen, resizePtyToFit])

  React.useEffect(() => {
    startTerminal(activeInstanceId)
  }, [activeInstanceId, startTerminal])

  return {
    getTerminalContainerRef,
    focusTerminalInstance,
    interruptTerminalInstance,
    pasteIntoTerminalInstance,
    runProjectScriptInTerminal,
    stopTerminalInstance,
  }
}

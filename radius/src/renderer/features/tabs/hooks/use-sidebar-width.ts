import {
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import {
  clampSidebarWidth,
  getMinimumSidebarWidth,
  readPersistedSidebarWidth,
  writePersistedSidebarWidth,
} from '@renderer/features/tabs/lib/sidebar-width'

type SidebarResizeSession = {
  direction: number
  latestWidth: number
  pointerId: number
  rafId: number | null
  startClientX: number
  startWidth: number
}

export function useSidebarWidth(sidebarOnRight = false): {
  handleResizePointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
  isResizingSidebar: boolean
  setSidebarWidth: Dispatch<SetStateAction<number>>
  sidebarMinimumWidth: number
  sidebarWidth: number
} {
  const sidebarMinimumWidth = getMinimumSidebarWidth(
    window.browserShell.platform.macOSMajorVersion,
  )
  const [sidebarWidth, setRawSidebarWidth] = useState<number>(() =>
    readPersistedSidebarWidth(sidebarMinimumWidth)
  )
  const [isResizingSidebar, setIsResizingSidebar] = useState(false)
  const resizeStateRef = useRef<SidebarResizeSession | null>(null)
  const lastPersistedWidthRef = useRef(sidebarWidth)

  const setSidebarWidth = useCallback<Dispatch<SetStateAction<number>>>((nextWidth) => {
    setRawSidebarWidth((previousWidth) => {
      const nextValue = typeof nextWidth === 'function'
        ? nextWidth(previousWidth)
        : nextWidth
      return clampSidebarWidth(nextValue, sidebarMinimumWidth)
    })
  }, [sidebarMinimumWidth])

  useEffect(() => {
    setRawSidebarWidth((previousWidth) => clampSidebarWidth(previousWidth, sidebarMinimumWidth))
  }, [sidebarMinimumWidth])

  useEffect(() => {
    if (isResizingSidebar) return
    if (lastPersistedWidthRef.current === sidebarWidth) return
    lastPersistedWidthRef.current = sidebarWidth
    writePersistedSidebarWidth(sidebarWidth)
  }, [isResizingSidebar, sidebarWidth])

  const flushPendingSidebarWidth = useCallback((session: SidebarResizeSession) => {
    if (session.rafId !== null) {
      window.cancelAnimationFrame(session.rafId)
      session.rafId = null
    }
    setSidebarWidth(session.latestWidth)
  }, [setSidebarWidth])

  const handleResizePointerMove = useCallback((event: PointerEvent) => {
    const session = resizeStateRef.current
    if (!session || event.pointerId !== session.pointerId) return
    const delta = event.clientX - session.startClientX
    session.latestWidth = clampSidebarWidth(session.startWidth + session.direction * delta, sidebarMinimumWidth)
    if (session.rafId !== null) return
    session.rafId = window.requestAnimationFrame(() => {
      session.rafId = null
      setSidebarWidth(session.latestWidth)
    })
  }, [setSidebarWidth, sidebarMinimumWidth])

  const handleResizePointerEnd = useCallback(
    (event: PointerEvent) => {
      const session = resizeStateRef.current
      if (!session || event.pointerId !== session.pointerId) return
      flushPendingSidebarWidth(session)
      resizeStateRef.current = null
      window.removeEventListener('pointermove', handleResizePointerMove)
      window.removeEventListener('pointerup', handleResizePointerEnd)
      window.removeEventListener('pointercancel', handleResizePointerEnd)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setIsResizingSidebar(false)
    },
    [flushPendingSidebarWidth, handleResizePointerMove],
  )

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      resizeStateRef.current = {
        direction: sidebarOnRight ? -1 : 1,
        latestWidth: sidebarWidth,
        pointerId: event.pointerId,
        rafId: null,
        startClientX: event.clientX,
        startWidth: sidebarWidth,
      }
      setIsResizingSidebar(true)
      window.addEventListener('pointermove', handleResizePointerMove)
      window.addEventListener('pointerup', handleResizePointerEnd)
      window.addEventListener('pointercancel', handleResizePointerEnd)
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    },
    [handleResizePointerEnd, handleResizePointerMove, sidebarWidth, sidebarOnRight],
  )

  useEffect(() => {
    return () => {
      window.removeEventListener('pointermove', handleResizePointerMove)
      window.removeEventListener('pointerup', handleResizePointerEnd)
      window.removeEventListener('pointercancel', handleResizePointerEnd)
      const session = resizeStateRef.current
      if (session && session.rafId !== null) {
        window.cancelAnimationFrame(session.rafId)
      }
      resizeStateRef.current = null
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [handleResizePointerEnd, handleResizePointerMove])

  return {
    handleResizePointerDown,
    isResizingSidebar,
    setSidebarWidth,
    sidebarMinimumWidth,
    sidebarWidth,
  }
}

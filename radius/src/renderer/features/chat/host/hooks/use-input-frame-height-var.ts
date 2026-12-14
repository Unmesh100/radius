import * as React from 'react'

import { syncChatInputFrameGeometry } from '@renderer/features/chat/components/chat-input-backing-geometry'

interface UseInputFrameHeightVarArgs {
  surfaceRef: React.RefObject<HTMLDivElement | null>
  inputFrameRef: React.RefObject<HTMLDivElement | null>
  isFullscreen: boolean
  bottomInsetExtra?: number
}

/**
 * Publish the chat composer's measured height as the
 * `--chat-transcript-bottom-inset` CSS custom property on the
 * surface root, so the transcript can reserve scroll padding equal
 * to the floating input frame's height in fullscreen mode.
 *
 * No-ops when `isFullscreen` is `false` (the docked layout uses a
 * static flex layout instead) and when `ResizeObserver` is
 * unavailable (the initial measurement still runs synchronously
 * inside `useLayoutEffect`).
 */
export function useInputFrameHeightVar({
  surfaceRef,
  inputFrameRef,
  isFullscreen,
  bottomInsetExtra = 0,
}: UseInputFrameHeightVarArgs): void {
  React.useLayoutEffect(() => {
    if (!isFullscreen) return

    const inputFrame = inputFrameRef.current
    if (!inputFrame) return

    const sync = () => {
      const surface = surfaceRef.current
      if (!surface) return

      // How much of the transcript's bottom edge the floating input actually
      // hides. The transcript subtracts it from its bottom inset to know how
      // far above the scroll end it still looks scrolled to the bottom. Measure
      // the opaque input card, not the frame: the frame's top padding is
      // transparent, and text behind it stays readable.
      const surfaceBottom = surface.getBoundingClientRect().bottom || window.innerHeight
      const occluder = inputFrame.querySelector<HTMLElement>('[data-chat-input-shell]') ?? inputFrame
      const inputFrameTop = occluder.getBoundingClientRect().top
      syncChatInputFrameGeometry(surface, inputFrame, bottomInsetExtra)
      surface.style.setProperty(
        '--chat-transcript-bottom-occlusion',
        `${Math.max(0, Math.ceil(surfaceBottom - inputFrameTop))}px`,
      )
    }

    sync()

    if (typeof ResizeObserver === 'undefined') return
    const resizeObserver = new ResizeObserver(sync)
    resizeObserver.observe(inputFrame)
    const surface = surfaceRef.current
    if (surface) {
      resizeObserver.observe(surface)
    }
    return () => resizeObserver.disconnect()
  }, [bottomInsetExtra, inputFrameRef, isFullscreen, surfaceRef])
}

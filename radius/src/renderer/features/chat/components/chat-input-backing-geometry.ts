interface BottomEdgeRect {
  bottom: number
}

export function getChatInputBackingBottomExtensionPx(
  inputFrameRect: BottomEdgeRect,
  inputShellAnchorRect: BottomEdgeRect,
): number {
  return Math.max(0, Math.ceil(inputFrameRect.bottom - inputShellAnchorRect.bottom))
}

function measureChatInputBackingBottomExtensionPx(inputFrame: HTMLElement, frameRect: BottomEdgeRect): number {
  const inputShellAnchor = inputFrame.querySelector<HTMLElement>('[data-chat-input-shell-anchor]')
  if (!inputShellAnchor) return 0

  return getChatInputBackingBottomExtensionPx(
    frameRect,
    inputShellAnchor.getBoundingClientRect(),
  )
}

/**
 * Height of the input frame that the start greeting is centered above.
 *
 * The default-browser suggestion sits inside the frame, above the composer.
 * It is excluded so the greeting keeps its place when the suggestion appears
 * or is dismissed, with no dependence on when the next measurement runs.
 */
export function getStartGreetingBottomInsetPx(
  inputFrameHeight: number,
  suggestionBlockHeight: number,
): number {
  return Math.max(0, Math.ceil(inputFrameHeight - Math.max(0, suggestionBlockHeight)))
}

export function measureStartGreetingBottomInsetPx(
  inputFrame: HTMLElement,
  inputFrameHeight: number,
): number {
  const suggestion = inputFrame.querySelector<HTMLElement>('.newtab-default-browser-prompt')
  if (!suggestion) return getStartGreetingBottomInsetPx(inputFrameHeight, 0)
  const marginBottom = Number.parseFloat(window.getComputedStyle(suggestion).marginBottom)
  return getStartGreetingBottomInsetPx(
    inputFrameHeight,
    suggestion.getBoundingClientRect().height + (Number.isFinite(marginBottom) ? marginBottom : 0),
  )
}

/** Use the same measurements before and after editor handoff. Read all bounds
 * before writing styles so a resize never needs a second layout for these insets. */
export function syncChatInputFrameGeometry(
  surface: HTMLElement,
  inputFrame: HTMLElement,
  bottomInsetExtra = 0,
): void {
  const frame = inputFrame.getBoundingClientRect()
  const height = Math.ceil(frame.height)
  const backing = measureChatInputBackingBottomExtensionPx(inputFrame, frame)
  const greeting = measureStartGreetingBottomInsetPx(inputFrame, frame.height)

  surface.style.setProperty('--chat-input-frame-height', `${height}px`)
  surface.style.setProperty('--chat-start-greeting-bottom-inset', `${greeting}px`)
  surface.style.setProperty('--chat-input-backing-bottom-extension', `${backing}px`)
  surface.style.setProperty('--chat-transcript-bottom-inset', `${Math.max(height + bottomInsetExtra + 16, 96)}px`)
}

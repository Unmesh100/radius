import React from 'react'
import { formatShortcutById } from '@shared/shortcuts/contracts'

const COMPOSER_FOCUS_HINT_DISPLAY = formatShortcutById('chat.focus-composer')

export const COMPOSER_FOCUS_HINT = COMPOSER_FOCUS_HINT_DISPLAY
  ? `${COMPOSER_FOCUS_HINT_DISPLAY} to focus`
  : undefined

export function useComposerFocusShortcut(focus: () => void) {
  React.useEffect(() => {
    // Fallback for the in-page case when the `chat.focus-composer`
    // globalShortcut registration is unavailable (another app owns Cmd+E):
    // with page focus the raw keydown still reaches this document. The
    // primary delivery is the host's `newtab:focus-intent` message, which
    // works even when key focus is in the address bar or native omnibar —
    // states this page's own key listeners can never observe.
    const handleFocusShortcut = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 'e' ||
        !event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      focus()
    }

    document.addEventListener('keydown', handleFocusShortcut, true)
    return () => {
      document.removeEventListener('keydown', handleFocusShortcut, true)
    }
  }, [focus])
}

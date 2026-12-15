import { useEffect, useRef } from 'react'

/** Restore surface-local state only when the conversation or mounted surface changes. */
export function useChatPageRouteChange(
  chatId: string | null,
  onChange: (previousChatId: string | null) => void,
  surfaceId: string | null = null,
): void {
  const previous = useRef({ chatId: null as string | null, surfaceId })
  useEffect(() => {
    const previousChatId = previous.current.chatId
    // The callback can change when attachments or host snapshots change. Such
    // renders must not schedule state updates or reset an in-progress draft.
    if (previousChatId === chatId && previous.current.surfaceId === surfaceId) return
    previous.current = { chatId, surfaceId }
    onChange(previousChatId)
  }, [chatId, onChange, surfaceId])
}

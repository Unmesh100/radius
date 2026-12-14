import React from 'react'
import { applyInternalPagePrivateState, persistInternalPageAppearance } from '@renderer/lib/internal-pages/theme'
import { BOOTSTRAP_PRESENTATION_SEED } from './chat-runtime-seeds'

export function useChatPageAccent() {
  const [profileColorHex, setProfileColorHex] = React.useState(BOOTSTRAP_PRESENTATION_SEED?.profile.colorHex ?? '#8ddfba')
  const updateProfile = React.useCallback(({ colorHex, offTheRecord }: { colorHex?: string; offTheRecord?: boolean }) => {
    if (typeof colorHex === 'string' && colorHex.trim()) {
      setProfileColorHex(colorHex)
      persistInternalPageAppearance({ colorHex })
    }
    applyInternalPagePrivateState(offTheRecord === true)
  }, [])
  return { profileColorHex, updateProfile }
}

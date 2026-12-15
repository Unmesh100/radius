import { useSyncExternalStore } from 'react'
import { rendererTabLayoutPreferenceStore } from '../state/renderer-tab-layout-preference-store'

/**
 * React compatibility adapter for the renderer-window preference store.
 * Preference IPC lifetime is owned by renderer startup, not by this hook.
 */
export function useTabLayoutPreference() {
  return useSyncExternalStore(
    rendererTabLayoutPreferenceStore.subscribe,
    rendererTabLayoutPreferenceStore.getSnapshot,
    rendererTabLayoutPreferenceStore.getSnapshot,
  )
}

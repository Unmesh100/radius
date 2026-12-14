import type { NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import { readChatBootRuntime } from './chat-boot-runtime'
import { applyRuntimeProviderPresentationSeed } from '@renderer/features/chat/runtime/browser-shell-runtime-providers'

export const BOOTSTRAP_PRESENTATION_SEED = (
  window as Window & { __radiusNewtabPresentationSeed?: NewtabPresentationSeed }
).__radiusNewtabPresentationSeed ?? null
applyRuntimeProviderPresentationSeed(BOOTSTRAP_PRESENTATION_SEED)

// A restored chat's own model can belong to a provider whose catalog is still
// loading; seed its label the same way so React matches the boot shell.
export const BOOT_CHAT_RUNTIME = readChatBootRuntime()
applyRuntimeProviderPresentationSeed(BOOT_CHAT_RUNTIME)

export function getPresentationSeedStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

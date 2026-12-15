import type { BrandIconName } from '@inspector/brand-icons/glyphs'
import { chatAppFavicons } from './chat-app-favicon-data.ts'

type AppArtwork = { idle: string; attention: string }
const artworkByIcon: Partial<Record<BrandIconName, AppArtwork>> = chatAppFavicons

export function getChatAppFavicon(icon: BrandIconName | undefined, needsAttention: boolean): string | undefined {
  const artwork = icon && artworkByIcon[icon]
  return needsAttention ? artwork?.attention : artwork?.idle
}

const appFavicons = new Set<string>(Object.values(chatAppFavicons).flatMap(({ idle, attention }) => [idle, attention]))

export function isChatAppFavicon(icon: string): boolean {
  return appFavicons.has(icon)
}

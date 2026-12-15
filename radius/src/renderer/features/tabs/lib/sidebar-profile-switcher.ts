export type SidebarProfileSwitcherVariant = 'pill' | 'icon'

export const SIDEBAR_PROFILE_LABEL_MAX_CHARS = 13
export const SIDEBAR_PROFILE_PILL_NAME_MAX_WIDTH_PX = 118
export const SIDEBAR_HEADER_LEFT_PADDING_PX = 8
export const SIDEBAR_HEADER_RIGHT_PADDING_PX = 8
export const SIDEBAR_HEADER_ACTION_GAP_PX = 2
export const SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX = 42
export const SIDEBAR_PROFILE_PILL_FIT_BUFFER_PX = 6

type SidebarProfileSwitcherLayout = {
  collapsed: boolean
  sidebarWidth: number
  trailingWidth: number
}

export function getSidebarProfileAvailableWidth({
  collapsed,
  sidebarWidth,
  trailingWidth,
}: SidebarProfileSwitcherLayout): number {
  if (collapsed) return 0

  return Math.max(
    0,
    sidebarWidth -
      SIDEBAR_HEADER_LEFT_PADDING_PX -
      SIDEBAR_HEADER_RIGHT_PADDING_PX -
      SIDEBAR_HEADER_ACTION_GAP_PX -
      trailingWidth -
      SIDEBAR_PROFILE_PILL_FIT_BUFFER_PX,
  )
}

export function getSidebarProfilePillMinimumWidth(trailingWidth: number): number {
  return SIDEBAR_HEADER_LEFT_PADDING_PX +
    SIDEBAR_HEADER_RIGHT_PADDING_PX +
    SIDEBAR_HEADER_ACTION_GAP_PX +
    trailingWidth +
    SIDEBAR_PROFILE_PILL_FIT_BUFFER_PX +
    SIDEBAR_PROFILE_PILL_NAME_MAX_WIDTH_PX
}

export function getSidebarProfileSwitcherVariant(
  layout: SidebarProfileSwitcherLayout,
): SidebarProfileSwitcherVariant {
  if (layout.collapsed) return 'icon'
  return getSidebarProfileAvailableWidth(layout) >= SIDEBAR_PROFILE_PILL_NAME_MAX_WIDTH_PX
    ? 'pill'
    : 'icon'
}

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import { truncateProfileSwitcherLabel } from '../../src/renderer/features/profiles/lib/profile-switcher-label.ts'
import {
  getSidebarProfilePillMinimumWidth,
  getSidebarProfileSwitcherVariant,
  SIDEBAR_HEADER_ACTION_GAP_PX,
  SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX,
  SIDEBAR_PROFILE_LABEL_MAX_CHARS,
} from '../../src/renderer/features/tabs/lib/sidebar-profile-switcher.ts'

const repoRoot = resolve(import.meta.dirname, '../..')

function readBrowserShellSource(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

test('sidebar profile switcher uses the pill when the measured trailing controls leave enough room', () => {
  const minimumWidth = getSidebarProfilePillMinimumWidth(SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX)

  assert.equal(
    getSidebarProfileSwitcherVariant({
      collapsed: false,
      sidebarWidth: minimumWidth,
      trailingWidth: SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX,
    }),
    'pill',
  )
  assert.equal(
    getSidebarProfileSwitcherVariant({
      collapsed: false,
      sidebarWidth: minimumWidth - 1,
      trailingWidth: SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX,
    }),
    'icon',
  )
  assert.equal(
    getSidebarProfileSwitcherVariant({
      collapsed: true,
      sidebarWidth: 360,
      trailingWidth: SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX,
    }),
    'icon',
  )
})

test('sidebar profile switcher stays as a pill longer when downloads are not visible', () => {
  const tabSearchOnlyWidth = SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX
  const downloadsAndTabSearchWidth =
    SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX * 2 + SIDEBAR_HEADER_ACTION_GAP_PX
  const tabSearchOnlyMinimumWidth = getSidebarProfilePillMinimumWidth(tabSearchOnlyWidth)
  const downloadsMinimumWidth = getSidebarProfilePillMinimumWidth(downloadsAndTabSearchWidth)

  assert.ok(tabSearchOnlyMinimumWidth < downloadsMinimumWidth)
  assert.equal(
    getSidebarProfileSwitcherVariant({
      collapsed: false,
      sidebarWidth: downloadsMinimumWidth - 1,
      trailingWidth: tabSearchOnlyWidth,
    }),
    'pill',
  )
  assert.equal(
    getSidebarProfileSwitcherVariant({
      collapsed: false,
      sidebarWidth: downloadsMinimumWidth - 1,
      trailingWidth: downloadsAndTabSearchWidth,
    }),
    'icon',
  )
})

test('sidebar profile switcher truncates long profile names before CSS ellipsis', () => {
  assert.equal(
    truncateProfileSwitcherLabel('Google Chrome cheese', SIDEBAR_PROFILE_LABEL_MAX_CHARS),
    'Google Chr...',
  )
  assert.equal(
    truncateProfileSwitcherLabel('Work', SIDEBAR_PROFILE_LABEL_MAX_CHARS),
    'Work',
  )
})

test('sidebar profile switcher uses a thick clipped border without border animation', () => {
  const stylesSource = readBrowserShellSource('src/renderer/shared/styles/browser-shell.css')
  const pillRule = stylesSource.match(/\.profile-switcher-pill\s*\{[^}]*\}/s)?.[0] ?? ''

  assert.match(
    pillRule,
    /--profile-switcher-pill-border:\s*color-mix\(in srgb, var\(--profile-color, var\(--theme-accent\)\) 12%, var\(--theme-border-subtle\)\);[\s\S]*height:\s*32px;[\s\S]*border:\s*1\.5px solid var\(--profile-switcher-pill-border\);[\s\S]*background-clip:\s*padding-box;/s,
  )
  assert.doesNotMatch(pillRule, /border-color 120ms ease/)
  assert.match(
    stylesSource,
    /\.tabs-sidebar\[data-resizing='true'\]\s+\.profile-switcher-pill,[\s\S]*transition:\s*none;/s,
  )
})

test('sidebar profile selector aligns vertically with tab search', () => {
  const stylesSource = readBrowserShellSource('src/renderer/shared/styles/browser-shell.css')
  const profileOffsetRule = stylesSource.match(/\.tabs-sidebar__header-actions > :first-child\s*\{[^}]*\}/s)?.[0] ?? ''
  const trailingOffsetRule = stylesSource.match(/\.tabs-sidebar__header-trailing\s*\{[^}]*\}/s)?.[0] ?? ''

  assert.match(profileOffsetRule, /transform:\s*translateY\(2px\);/)
  assert.match(trailingOffsetRule, /transform:\s*translateY\(2px\);/)
})

test('sidebar header aligns with the tab rows on either side of the window', () => {
  const css = readBrowserShellSource('src/renderer/shared/styles/browser-shell.css')
  const header = css.match(/\.tabs-sidebar__header\s*\{[^}]*\}/s)?.[0] ?? ''
  assert.match(header, /padding-left: var\(--tabs-sidebar-row-left-inset\)/)
})

test('sidebar profile icon shares the tab-search hover wash', () => {
  const stylesSource = readBrowserShellSource('src/renderer/shared/styles/browser-shell.css')

  assert.match(
    stylesSource,
    /\.profile-switcher-icon\s*\{[\s\S]*width:\s*42px;[\s\S]*height:\s*32px;[\s\S]*border:\s*none;[\s\S]*box-shadow:\s*none;[\s\S]*outline:\s*none;/s,
  )
  assert.match(
    stylesSource,
    /\.profile-switcher-icon:focus\s*\{[\s\S]*outline:\s*none;[\s\S]*box-shadow:\s*none;[\s\S]*\}/s,
  )
  assert.match(
    stylesSource,
    /\.profile-switcher-icon:hover\s*\{[\s\S]*background:\s*rgba\(255, 255, 255, 0\.5\);[\s\S]*color:\s*var\(--theme-fg-primary, #1a1a1a\);[\s\S]*\}/s,
  )
  assert.match(
    stylesSource,
    /:root\.dark\s+\.profile-switcher-icon:hover\s*\{[\s\S]*background:\s*rgba\(255, 255, 255, 0\.08\);[\s\S]*color:\s*var\(--theme-fg-primary, #f5f5f5\);[\s\S]*\}/s,
  )
})

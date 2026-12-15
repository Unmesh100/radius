import { creationBranchLabel, type ChatCreationSeed } from '@shared/chat/chat-creation-seed'
import type { ChatRuntimePresentation } from '@shared/chat/chat-runtime-presentation-memory'
import { isWorktreeWorkspace } from '@renderer/features/workspaces/lib/workspace-metadata'
/**
 * Plain-DOM first-paint shell for the chat surface (the Radius newtab).
 *
 * Rendered by `boot.tsx` before the React chat app chunk has even started
 * parsing. It reproduces — with the exact same class names, so the swap is
 * pixel-stable — the app's own first frame:
 *
 *   - `ChatPageShell` canvas + glow blobs   (packages/chat-ui/src/shells/ChatPageShell.tsx)
 *   - `ChatSurfaceLayout` fullscreen frame  (features/chat/components/chat-surface-layout.tsx)
 *   - the start-screen greeting              (use-chat-transcript.tsx `startScreenContent`)
 *   - the composer card + toolbar replicas  (packages/chat-ui/src/composer/ChatInput.tsx:
 *     plus button, model pill, speed toggle, effort indicator, ⌘E focus hint,
 *     send button)
 *   - the "Work in a project" control row   (use-chat-project.tsx `startComposerProjectControls`)
 *
 * Destination-specific branch and default-browser presentation come from the
 * same birth seed as React; later host snapshots only refresh that state.
 *
 * The composer's editor slot is a real `<textarea>` that owns focus and
 * buffers keystrokes into `./prelaunch-composer` until the TipTap editor
 * mounts and adopts them. Everything else is inert until hydration — the
 * same as today, where no UI exists at all until the full bundle parses.
 *
 * No React on purpose: this file plus `prelaunch-composer.ts` and the boot
 * entry are the entire critical JS chunk (~a few KB instead of ~3.7 MB).
 *
 * If the source components' class strings change, update the copies here —
 * a mismatch degrades gracefully to a brief visual settle at handoff.
 */

import {
  markPrelaunchComposerSubmitRequested,
  onPrelaunchBootShellDismiss,
  registerPrelaunchComposerTextarea,
  setPrelaunchComposerComposing,
} from './prelaunch-composer'
import { syncChatInputFrameGeometry } from '@renderer/features/chat/components/chat-input-backing-geometry'
import type { NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import type { ChatPageContextSeed } from '@shared/chat/chat-page-context'
import type { NewtabTabSnapshot } from '@shared/internal-pages/contracts/chat'
import { hostnameOrUrl } from '@renderer/features/chat/input/browser-shell-url-labels'
import { connectPageFocus, pageFocus } from '../shared/page-focus'
import { internalPageLoadingMarkup } from '../shared/loading-placeholder'
import { brandIconMarkup, type BrandIconName } from '@inspector/brand-icons/glyphs'

const BOOT_SHELL_ELEMENT_ID = 'radius-chat-boot-shell'

// Mirrors DEFAULT_INTERNAL_CHAT_ACCENT in use-chat-page-bridge.ts: the app's first frame
// always uses this accent (profiles:updated retints it later), so the boot
// shell must too for a seamless swap.
const DEFAULT_INTERNAL_CHAT_ACCENT = '#8ddfba'

// Mirrors the ChatInput default placeholder (packages/chat-ui/src/composer/ChatInput.tsx).
const COMPOSER_PLACEHOLDER = 'Plan, @ for context, / for skills, ...'

// Mirrors `focusHint` in use-chat-composer.tsx (composerController.focusHint). Shown while
// the composer is empty and the guest document does not own keyboard focus —
// the same condition ChatInput uses (its editor-focus event only fires once
// the document has focus, and Cmd+T focuses the address bar in the chrome).
const COMPOSER_FOCUS_HINT = '⌘E to focus'

// Static replicas of the settled composer toolbar's runtime controls
// (ModelSelector pill + speed toggle + thinking-level indicator in
// ChatInput.tsx). The typed presentation seed supplies the exact labels and
// control visibility; these constants are only the missing-seed fallback.
const MODEL_SELECTOR_LABEL = 'Opus'
const EFFORT_LEVEL_LABEL = 'Extra High'

// Mirrors BASE_HEIGHT_PX in packages/chat-ui/src/composer/TipTapEditor.tsx.
const COMPOSER_BASE_HEIGHT_PX = 32
const COMPOSER_MAX_HEIGHT_PX = 208

// Mirrors the TipTapEditor default className (packages/chat-ui/src/composer/TipTapEditor.tsx),
// plus `block` because a raw textarea is inline-block by default.
const COMPOSER_EDITOR_CLASS =
  'app-selection-surface chat-input-scroll block w-full bg-transparent px-1 py-2.5 text-[15px] '
  + 'text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-neutral-100 '
  + 'dark:placeholder:text-neutral-500 resize-none overflow-y-auto'

// Mirrors the non-minimal containerClasses in ChatInput.tsx.
const COMPOSER_CARD_CLASS =
  'chat-input-card relative z-30 mt-0 w-full self-start transition-colors rounded-[28px] border '
  + 'border-[var(--chat-input-border)] bg-[var(--chat-input-bg)] px-3 pt-2 pb-2 '
  + 'shadow-[var(--chat-input-shadow)] transition-colors duration-[var(--interaction-duration,80ms)]'

// Mirrors buildChatSurfaceAccentStyle in features/chat/components/chat-surface.helpers.ts
// (imported here as a literal copy: the helpers module drags the runtime-provider
// graph, which must stay out of the boot chunk).
function accentStyleVars(accent: string): Array<[string, string]> {
  return [
    ['--chat-input-send-bg', accent],
    ['--chat-input-send-bg-hover', accent],
    ['--chat-user-bubble-bg', 'color-mix(in srgb, var(--chat-input-send-bg) 24%, var(--chat-canvas, #ffffff))'],
    ['--chat-user-bubble-text', 'var(--theme-fg-primary)'],
    ['--chat-inline-bubble-read-bg', 'var(--chat-user-bubble-bg)'],
    ['--chat-inline-bubble-read-text', 'var(--chat-user-bubble-text)'],
    ['--chat-page-glow-primary-start', `color-mix(in srgb, ${accent} 4%, transparent)`],
    ['--chat-page-glow-primary-mid', `color-mix(in srgb, ${accent} 1%, transparent)`],
    ['--chat-page-glow-secondary-start', `color-mix(in srgb, ${accent} 5%, transparent)`],
    ['--chat-page-glow-secondary-mid', `color-mix(in srgb, ${accent} 1%, transparent)`],
    ['--chat-page-glow-primary-start-dark', 'transparent'],
    ['--chat-page-glow-primary-mid-dark', 'transparent'],
    ['--chat-page-glow-secondary-start-dark', 'transparent'],
    ['--chat-page-glow-secondary-mid-dark', 'transparent'],
  ]
}

// Inline copies of the icons the app's first frame shows (lucide-react
// renders equivalent SVG markup at runtime).
function lucideSvg(paths: string, size: number, strokeWidth: number, extraClass = ''): string {
  return (
    `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" `
    + `stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"`
    + (extraClass ? ` class="${extraClass}"` : '')
    + `>${paths}</svg>`
  )
}

const PLUS_ICON = lucideSvg('<path d="M5 12h14"/><path d="M12 5v14"/>', 16, 2, 'size-4')
const ARROW_UP_ICON = lucideSvg('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>', 20, 1.8, 'size-5')
const FOLDER_PLUS_ICON = lucideSvg(
  '<path d="M12 10v6"/><path d="M9 13h6"/>'
  + '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  14,
  1.8,
)
const FOLDER_ICON = lucideSvg(
  '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  14, 1.8,
)
const WORKTREE_ICON = lucideSvg(
  '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3"/><path d="m15 9 6-6"/>',
  14, 1.8,
).replace('<svg ', '<svg style="transform:rotate(90deg)" ')
const BRANCH_ICON = lucideSvg(
  '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  15, 1.8,
)
const CHEVRON_DOWN_ICON = lucideSvg('<path d="m6 9 6 6 6-6"/>', 14, 1.8)
const ZAP_ICON_PATH = '<path d="M4 14a1 1 0 0 1-.78-1.63l9-11a.5.5 0 0 1 .87.48l-1.69 6.2A1 1 0 0 0 12.37 9H20a1 1 0 0 1 .78 1.63l-9 11a.5.5 0 0 1-.87-.48l1.69-6.2A1 1 0 0 0 11.63 14z"/>'
const SHIELD_ICON_PATH = '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>'

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

// T3-style controls reserve the same icon and text bounds before React mounts.
function modelSelectorMarkup(label: string, effortLabel?: string, modelIcon?: BrandIconName): string {
  const safeLabel = escapeHtml(label.replace(/^GPT[-\s]*/i, ''))
  const chevron = lucideSvg('<path d="m6 9 6 6 6-6"/>', 14, 2.25, 't3-control-chevron')
  const brain = lucideSvg('<path d="M12 18V5"/><path d="M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4"/><path d="M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5A4 4 0 0 0 5 14.5a4 4 0 1 0 7 3.5 4 4 0 1 0 7-3.5 4 4 0 0 0-1.402-8"/>', 16, 2, 't3-control-icon')
  return `<button type="button" class="t3-composer-control t3-model-trigger" aria-haspopup="dialog" aria-expanded="false" aria-label="Select model">`
    + (modelIcon ? `<span class="t3-control-icon">${brandIconMarkup(modelIcon)}</span>` : '')
    + `<span class="t3-control-label">${safeLabel}</span>${chevron}</button>`
    + (effortLabel ? `<button type="button" class="t3-composer-control t3-effort-trigger" aria-haspopup="menu" aria-expanded="false" aria-label="Reasoning effort">${brain}<span class="t3-control-label">${escapeHtml(effortLabel)}</span>${chevron}</button>` : '')
}

// Static settled replica of RuntimeSpeedToggle. Keeping this control in the
// boot shell reserves the same toolbar width before React mounts, so the
// effort control does not slide sideways during hydration.
function speedToggleMarkup(speed: string): string {
  const fastEnabled = speed === 'fast'
  const iconColorClass = fastEnabled
    ? 'fill-[var(--chat-input-send-bg)] text-[var(--chat-input-send-bg)]'
    : 'fill-transparent text-[var(--chat-toolbar-icon)] group-hover:text-[var(--chat-toolbar-icon-hover)]'
  const icon = lucideSvg(
    ZAP_ICON_PATH,
    14,
    2,
    `size-3.5 transition-[color,fill,stroke] duration-150 ease-out ${iconColorClass}`,
  )
  return (
    `<div class="group relative shrink-0">`
    + `<button type="button" aria-label="Fast" aria-pressed="${fastEnabled}" `
    + `class="t3-composer-control t3-speed-trigger">`
    + `<span data-animate="false" class="chat-input-speed-toggle-icon inline-flex size-4 shrink-0 items-center justify-center">${icon}</span>`
    + `<span aria-hidden="true" data-visible="${fastEnabled}" class="chat-input-speed-toggle-label whitespace-nowrap text-[13px] font-normal leading-[18px] text-[var(--chat-toolbar-icon-hover)]">Fast</span>`
    + `</button></div>`
  )
}

// Static replica of the closed PermissionSelector used by the internal chat
// surface. The selected policy stays visible until the compact breakpoint.
function permissionSelectorMarkup(permissionMode: string, antigravity: boolean): string {
  let label = antigravity ? 'Supervised' : 'Default permissions'
  let iconPaths =
    '<path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/>'
    + '<path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/>'
    + '<path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/>'
    + '<path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>'

  if (permissionMode === 'auto-accept-edits' && antigravity) {
    label = 'Auto-accept edits'
    iconPaths = '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L9 17l-4 1 1-4Z"/>'
  } else if ((permissionMode === 'ask' && !antigravity) || (permissionMode === 'auto-accept-edits' && !antigravity)) {
    label = 'Ask every time'
    iconPaths = SHIELD_ICON_PATH
      + '<path d="M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'
  } else if (permissionMode === 'auto-approve') {
    label = antigravity ? 'Auto' : 'Auto approve'
    iconPaths = SHIELD_ICON_PATH + '<path d="m9 12 2 2 4-4"/>'
  } else if (permissionMode === 'bypass') {
    label = 'Full access'
    iconPaths =
      '<path d="m2 2 20 20"/>'
      + '<path d="M5 5a1 1 0 0 0-1 1v7c0 5 3.5 7.5 7.67 8.94a1 1 0 0 0 .67.01c2.35-.82 4.48-1.97 5.9-3.71"/>'
      + '<path d="M9.309 3.652A12.252 12.252 0 0 0 11.24 2.28a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1v7a9.784 9.784 0 0 1-.08 1.264"/>'
  }

  const safeLabel = escapeHtml(label)
  const icon = lucideSvg(iconPaths, 14, 1.8, 'size-3.5')
  return (
    `<div class="-ml-1 min-w-0 shrink-0"><div class="relative"><div><div class="inline-flex">`
    + `<button type="button" class="chat-input-permission-toggle inline-flex h-8 max-w-[180px] items-center gap-1.5 px-2 rounded-full border border-transparent bg-transparent text-[13px] font-normal leading-none text-[var(--chat-toolbar-icon)] transition-colors hover:bg-[var(--chat-surface-muted)] hover:text-[var(--chat-toolbar-icon-hover)] active:bg-[var(--chat-surface-muted)] disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap" `
    + `data-tone="${permissionMode === 'bypass' ? 'warning' : ''}" aria-haspopup="menu" aria-expanded="false" aria-label="${safeLabel}">`
    + icon
    + `<span class="truncate">${safeLabel}</span>`
    + `</button></div></div></div></div>`
  )
}

// Keep the same dimensions/classes as ChatInput -> PageReferenceCard. This is
// rendered before React loads, so no card entrance or composer resize is needed.
function pageContextCardMarkup(page: ChatPageContextSeed['page'] | null | undefined): string {
  if (!page) return ''
  const title = escapeHtml(page.label)
  const subtitle = escapeHtml(hostnameOrUrl(page.url))
  const fallback = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-6 w-6 text-blue-500"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M9 21V9"/></svg>'
  const icon = page.favicon && /^(https?:|radius:|chrome-extension:|data:image\/)/i.test(page.favicon)
    ? `<img data-radius-boot-context-favicon src="${escapeHtml(page.favicon)}" alt="" class="h-6 w-6 rounded-md">`
    : fallback
  return `<div data-radius-boot-page-context class="-mx-1 flex flex-row gap-2 overflow-x-auto overflow-y-visible rounded-t-2xl px-1 pb-2 pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">`
    + `<div data-attachment-card="true" class="group/reference relative flex w-[220px] max-w-full shrink-0 items-center gap-3 rounded-2xl bg-[var(--chat-attachment-card-bg,#f5f5f5)] px-3 py-2 text-left shadow-none dark:shadow-none">`
    + `<span data-attachment-card-leading="true" class="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[var(--chat-attachment-icon-bg,#fff)] text-neutral-500 shadow-sm dark:text-neutral-300">${icon}<span data-radius-boot-context-fallback hidden>${fallback}</span></span>`
    + `<span class="min-w-0 flex-1"><span data-attachment-card-title="true" class="block truncate text-[15px] font-medium text-neutral-900 dark:text-neutral-100" title="${title}">${title}</span>`
    + `<span data-attachment-card-subtitle="true" class="block truncate text-sm text-neutral-500 dark:text-neutral-400" title="${subtitle}">${subtitle}</span></span>`
    + `<button type="button" data-radius-boot-context-remove aria-label="Remove page reference" class="absolute -right-1 -top-1 inline-flex h-4 w-4 scale-95 items-center justify-center rounded-full bg-neutral-300/95 text-neutral-600 opacity-0 shadow-sm group-hover/reference:scale-100 group-hover/reference:opacity-100 group-focus-within/reference:scale-100 group-focus-within/reference:opacity-100 hover:bg-neutral-300 hover:text-neutral-700 focus-visible:scale-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 dark:bg-neutral-800/95 dark:text-neutral-200 dark:hover:bg-neutral-700">`
    + `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="h-3 w-3"><path d="m18 6-12 12M6 6l12 12"/></svg></button></div></div>`
}

/** The runtime half of a presentation seed: all the composer controls need. */
type BootRuntimePresentation = { runtime: ChatRuntimePresentation }

function composerCardMarkup(presentationSeed?: BootRuntimePresentation | null, pageContext?: ChatPageContextSeed['page'] | null, startSurface = false, projectAttachment?: NewtabTabSnapshot['projectAttachment'], creationSeed?: ChatCreationSeed | null): string {
  const modelLabel = presentationSeed?.runtime.modelLabel ?? MODEL_SELECTOR_LABEL
  const intelligenceLabel = presentationSeed?.runtime.intelligenceLabel ?? EFFORT_LEVEL_LABEL
  const showIntelligence = presentationSeed?.runtime.showIntelligence !== false
  const showSpeed = presentationSeed?.runtime.showSpeed === true
  const speed = presentationSeed?.runtime.selection.speed ?? 'standard'
  const permissionMode = presentationSeed?.runtime.selection.permissionMode ?? 'default'
  return (
    `<div class="pointer-events-auto relative mx-auto w-full max-w-3xl">`
    + (startSurface && creationSeed?.defaultBrowserPrompt === 'visible' ? defaultBrowserPromptMarkup() : '')
    + (startSurface ? startProjectControlsMarkup(projectAttachment, creationSeed) : '')
    + `<div data-chat-input-drop-zone="" class="pointer-events-none rounded-2xl transition-colors">`
    + `<div class="pointer-events-none relative overflow-visible px-2 pb-0.5 transition-all duration-120 ease-in-out">`
    + `<div data-chat-input-drop-zone="" class="rounded-2xl transition-colors">`
    + `<div data-chat-input-shell-anchor="" class="relative w-full">`
    + `<div aria-hidden="true" data-chat-input-backing="" class="pointer-events-none absolute"></div>`
    + `<div data-chat-input-shell="" class="${COMPOSER_CARD_CLASS}">`
    + `<div class="flex flex-col">`
    + `<div class="flex flex-col gap-1">`
    + pageContextCardMarkup(pageContext)
    + `<div data-radius-boot-composer-editor-row="" class="relative [&_.chat-input-scroll]:pr-24">`
    + `<div data-radius-boot-composer-focus-hint="" aria-hidden="true" `
    + `class="pointer-events-none absolute right-1 top-2.5 z-10 select-none whitespace-nowrap text-[11px] leading-4 text-[var(--chat-input-placeholder)]">${COMPOSER_FOCUS_HINT}</div>`
    + `<textarea data-radius-boot-composer-input="" rows="1" class="${COMPOSER_EDITOR_CLASS}" `
    + `style="min-height:${COMPOSER_BASE_HEIGHT_PX}px;max-height:${COMPOSER_MAX_HEIGHT_PX}px" `
    + `placeholder="${COMPOSER_PLACEHOLDER}" aria-label="Message" autocomplete="off" spellcheck="true"></textarea>`
    + `</div></div>`
    + `<div class="overflow-visible transition-all duration-120 ease-in-out mt-1.5 max-h-10 opacity-100">`
    + `<div class="chat-input-toolbar flex items-center justify-between gap-3 px-0.5">`
    + `<div class="chat-input-toolbar-leading flex min-w-0 items-center gap-2">`
    + `<div class="-ml-1 shrink-0">`
    + `<button type="button" aria-label="Add context" title="Add context" `
    + `class="inline-flex items-center justify-center size-8 rounded-full text-[var(--chat-toolbar-icon)] transition-colors">${PLUS_ICON}</button>`
    + `</div>`
    + permissionSelectorMarkup(permissionMode, presentationSeed?.runtime.selection.provider === 'antigravity')
    + `</div>`
    + `<div data-chat-runtime-effort="${showIntelligence}" class="chat-input-toolbar-trailing flex min-w-0 items-center justify-end gap-1">`
    + (showSpeed ? speedToggleMarkup(speed) : '')
    + modelSelectorMarkup(modelLabel, showIntelligence ? intelligenceLabel : undefined, presentationSeed?.runtime.modelIcon)
    + `<button type="button" disabled data-radius-boot-composer-send="" aria-label="Send message" `
    + `class="chat-input-send inline-flex items-center justify-center size-8 shrink-0 rounded-full bg-[var(--chat-input-send-bg)] text-[var(--chat-input-send-fg)] disabled:pointer-events-none disabled:opacity-50 transition-none">${ARROW_UP_ICON}</button>`
    + `</div></div></div></div>`
    + `</div></div></div></div></div>`
  )
}

function startProjectControlsMarkup(projectAttachment?: NewtabTabSnapshot['projectAttachment'], creationSeed?: ChatCreationSeed | null): string {
  const label = escapeHtml(projectAttachment?.projectLabel?.trim() || 'Work in a project')
  const hasProject = Boolean(projectAttachment?.projectPath || creationSeed?.project)
  const projectIcon = isWorktreeWorkspace(projectAttachment) || isWorktreeWorkspace(creationSeed?.project)
    ? WORKTREE_ICON : hasProject ? FOLDER_ICON : FOLDER_PLUS_ICON
  return (
    `<div class="newtab-controls chat-input-project-strip"><div class="newtab-menu-anchor">`
    + `<button type="button" class="newtab-bottom-control newtab-project-control" aria-haspopup="menu" aria-expanded="false" title="${label}">`
    + projectIcon
    + `<span class="newtab-control-label">${label}</span>`
    + CHEVRON_DOWN_ICON
    + `</button></div>`
    + (creationSeed?.project ? `<div class="newtab-menu-anchor"><button type="button" class="newtab-bottom-control newtab-branch-control" aria-haspopup="menu" aria-expanded="false">${BRANCH_ICON}<span>${escapeHtml(creationBranchLabel(creationSeed) ?? 'Loading')}</span>${CHEVRON_DOWN_ICON}</button></div>` : '')
    + `</div>`
  )
}

function defaultBrowserPromptMarkup(): string {
  return `<section class="newtab-default-browser-prompt" aria-label="Default browser suggestion"><div class="newtab-default-browser-copy"><span class="newtab-default-browser-copy-full">Radius works best as your default browser</span><span class="newtab-default-browser-copy-compact">Make Radius your default</span></div><div class="newtab-default-browser-actions"><button type="button" class="newtab-default-browser-secondary">Try for 7 days</button><button type="button" class="newtab-default-browser-primary">Set default</button><button type="button" class="newtab-default-browser-dismiss" aria-label="Dismiss default browser suggestion"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m18 6-12 12M6 6l12 12"/></svg></button></div></section>`
}

function startScreenMarkup(projectAttachment?: NewtabTabSnapshot['projectAttachment']): string {
  const projectLabel = projectAttachment?.projectLabel?.trim()
  const greeting = projectLabel
    ? `What should we build in <button type="button" aria-haspopup="menu" aria-expanded="false"${projectAttachment?.worktreeStatus === 'creating' ? ' disabled' : ''}>${escapeHtml(projectLabel)}</button>?`
    : 'What can I help you with?'
  return (
    `<div class="internal-chat-start-screen internal-chat-start-screen--settled">`
    + `<div class="internal-chat-start-greeting"><h1>${greeting}</h1></div>`
    + `</div>`
  )
}

function bootShellMarkup(
  startSurface: boolean,
  presentationSeed?: BootRuntimePresentation | null,
  pageContext?: ChatPageContextSeed['page'] | null,
  projectAttachment?: NewtabTabSnapshot['projectAttachment'],
  creationSeed?: ChatCreationSeed | null,
): string {
  const surfaceClass = startSurface
    ? 'internal-chat-surface internal-chat-surface--start'
    : 'internal-chat-surface'

  // ChatSurfaceLayout (fullscreen) inside ChatPageShell (contentWidth="full").
  return (
    `<div class="relative h-full w-full overflow-hidden bg-[#fffefe] dark:bg-[#000000]">`
    + `<div class="pointer-events-none absolute inset-0">`
    + `<div class="absolute left-1/2 top-1/2 h-136 w-136 -translate-x-[65%] -translate-y-[20%] rounded-full bg-[radial-gradient(circle,var(--chat-page-glow-primary-start,rgba(255,191,211,0.04))_0%,var(--chat-page-glow-primary-mid,rgba(255,191,211,0.01))_38%,transparent_72%)] blur-2xl dark:bg-[radial-gradient(circle,var(--chat-page-glow-primary-start-dark,var(--chat-page-glow-primary-start,rgba(181,120,255,0.18)))_0%,var(--chat-page-glow-primary-mid-dark,var(--chat-page-glow-primary-mid,rgba(181,120,255,0.05)))_40%,transparent_72%)]"></div>`
    + `<div class="absolute left-1/2 top-1/2 h-120 w-120 translate-x-[5%] translate-y-[2%] rounded-full bg-[radial-gradient(circle,var(--chat-page-glow-secondary-start,rgba(255,224,230,0.05))_0%,var(--chat-page-glow-secondary-mid,rgba(255,224,230,0.01))_42%,transparent_72%)] blur-3xl dark:bg-[radial-gradient(circle,var(--chat-page-glow-secondary-start-dark,var(--chat-page-glow-secondary-start,rgba(255,214,240,0.12)))_0%,var(--chat-page-glow-secondary-mid-dark,var(--chat-page-glow-secondary-mid,rgba(255,214,240,0.04)))_42%,transparent_72%)]"></div>`
    + `</div>`
    + `<div class="relative z-10 h-full pt-0"><div class="relative flex h-full w-full flex-col"><div class="min-h-0 flex-1">`
    + `<div data-browser-shell-chat-presentation="fullscreen" data-radius-boot-surface="" class="relative flex h-full min-h-0 flex-col ${surfaceClass}" `
    + `style="--chat-transcript-bottom-inset:96px;--chat-bottom-dock-height:0px">`
    + `<div class="absolute inset-y-0 left-0 min-w-0 overflow-hidden" style="right:0px">`
    + `<div class="absolute inset-0 overflow-hidden">${startSurface ? startScreenMarkup(projectAttachment) : internalPageLoadingMarkup('chat')}</div>`
    + `<div data-chat-input-frame="" class="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-1 pt-4" style="bottom:0px">`
    + composerCardMarkup(presentationSeed, pageContext, startSurface, projectAttachment, creationSeed)
    + `</div>`
    + `</div>`
    + `</div>`
    + `</div></div></div>`
    + `</div>`
  )
}

function wireComposerTextarea(container: HTMLElement, initialComposerFocus: boolean): void {
  const textarea = container.querySelector<HTMLTextAreaElement>('textarea[data-radius-boot-composer-input]')
  if (!textarea) return
  const sendButton = container.querySelector<HTMLButtonElement>('button[data-radius-boot-composer-send]')
  const editorRow = container.querySelector<HTMLElement>('[data-radius-boot-composer-editor-row]')
  const focusHint = container.querySelector<HTMLElement>('[data-radius-boot-composer-focus-hint]')

  const syncFocusHint = () => {
    if (!focusHint) return
    // Mirrors ChatInput's showFocusHint: hidden once the composer has real
    // keyboard focus (guest document focused) or holds any text. Cmd+T leaves
    // keyboard focus in the browser chrome's address bar, so the hint shows
    // on the settled newtab frame.
    const editorFocused = document.hasFocus() && document.activeElement === textarea
    const show = !editorFocused && textarea.value.trim().length === 0
    focusHint.style.display = show ? '' : 'none'
    // ChatInput pads the editor under the hint ([&_.chat-input-scroll]:pr-24).
    if (editorRow) {
      editorRow.classList.toggle('[&_.chat-input-scroll]:pr-24', show)
    }
  }

  const syncAffordances = () => {
    // Auto-grow like the TipTap editor (base 32px, scrolls past the cap).
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, COMPOSER_BASE_HEIGHT_PX), COMPOSER_MAX_HEIGHT_PX)}px`
    if (sendButton) sendButton.disabled = textarea.value.trim().length === 0
    syncFocusHint()
  }

  textarea.addEventListener('input', syncAffordances)
  textarea.addEventListener('focus', syncFocusHint)
  textarea.addEventListener('blur', syncFocusHint)
  window.addEventListener('focus', syncFocusHint)
  window.addEventListener('blur', syncFocusHint)
  textarea.addEventListener('compositionstart', () => setPrelaunchComposerComposing(true))
  textarea.addEventListener('compositionend', () => setPrelaunchComposerComposing(false))
  textarea.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
    // Enter = send in the real composer. Record the intent for the app to
    // replay after hydration, without inserting a literal newline into the
    // buffer. Shift+Enter falls through to the textarea's native newline,
    // matching the editor's hard break.
    event.preventDefault()
    if (textarea.value.trim().length > 0) {
      markPrelaunchComposerSubmitRequested()
    }
  })

  registerPrelaunchComposerTextarea(textarea)
  syncAffordances()
  connectPageFocus()
  const unbindFocus = pageFocus.bind(() => {
    if (!textarea.isConnected) return false
    if (document.activeElement !== textarea) textarea.focus({ preventScroll: true })
    return document.activeElement === textarea
  })
  onPrelaunchBootShellDismiss(() => {
    // These listeners retain the boot textarea after its container is removed.
    // Only retire this shell's handlers; pageFocus may already own the editor.
    window.removeEventListener('focus', syncFocusHint)
    window.removeEventListener('blur', syncFocusHint)
    unbindFocus()
  })
  if (initialComposerFocus) pageFocus.requestInitialComposerFocus()
  syncFocusHint()
}

function syncBootShellInputFrameGeometry(container: HTMLElement): void {
  const surface = container.querySelector<HTMLElement>('[data-radius-boot-surface]')
  const inputFrame = container.querySelector<HTMLElement>('[data-chat-input-frame]')
  if (!surface || !inputFrame) return

  syncChatInputFrameGeometry(surface, inputFrame)
}

/**
 * Mounts the boot shell into its own element on <body> (the React app owns
 * `#app`). Removed via `dismissPrelaunchBootShell()` once the app's composer
 * has adopted the buffered input.
 */
export function mountChatBootShell(options: {
  startSurface: boolean
  initialComposerFocus?: boolean
  presentationSeed?: NewtabPresentationSeed | null
  /** This chat's own remembered runtime. Wins over the shared new-chat seed. */
  chatRuntime?: ChatRuntimePresentation | null
  pageContext?: ChatPageContextSeed['page'] | null
  onRemovePageContext?: (id: string) => void
  projectAttachment?: NewtabTabSnapshot['projectAttachment']
  creationSeed?: ChatCreationSeed | null
}): void {
  if (document.getElementById(BOOT_SHELL_ELEMENT_ID)) return

  const container = document.createElement('div')
  container.id = BOOT_SHELL_ELEMENT_ID
  container.style.position = 'fixed'
  container.style.inset = '0'
  container.style.zIndex = '9999'
  const accent = options.presentationSeed?.profile.colorHex ?? DEFAULT_INTERNAL_CHAT_ACCENT
  for (const [name, value] of accentStyleVars(accent)) {
    container.style.setProperty(name, value)
  }
  // The composer controls paint this chat's own runtime when it is remembered.
  const runtimePresentation = options.chatRuntime ? { runtime: options.chatRuntime } : options.presentationSeed
  container.innerHTML = bootShellMarkup(options.startSurface, runtimePresentation, options.pageContext, options.projectAttachment, options.creationSeed)

  container.querySelector('[data-radius-boot-context-favicon]')?.addEventListener('error', (event) => {
    (event.currentTarget as HTMLImageElement).hidden = true
    const fallback = container.querySelector<HTMLElement>('[data-radius-boot-context-fallback]')
    if (fallback) fallback.hidden = false
  })
  container.querySelector('[data-radius-boot-context-remove]')?.addEventListener('click', () => {
    if (!options.pageContext) return
    options.onRemovePageContext?.(options.pageContext.id)
    container.querySelector('[data-radius-boot-page-context]')?.remove()
    syncBootShellInputFrameGeometry(container)
  })

  const handleResize = () => syncBootShellInputFrameGeometry(container)

  const mount = () => {
    if (!document.body) return
    document.body.appendChild(container)
    document.getElementById('radius-initial-page-loading')?.remove()
    wireComposerTextarea(container, options.initialComposerFocus === true)
    // Measure after the markup is live so the logo/composer sit exactly where
    // the app's measured layout (useInputFrameHeightVar) will put them.
    syncBootShellInputFrameGeometry(container)
    const creationGeneration = options.creationSeed?.generation
    if (creationGeneration) {
      // The native handoff keeps its cover until this document has installed
      // the birth state and crossed a render opportunity. The fork then owns
      // actual surface/window presentation; this marker alone never reveals it.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        document.documentElement.dataset.radiusChatCreationReady = creationGeneration
      }))
    }
    window.addEventListener('resize', handleResize)
  }

  if (document.body) {
    mount()
  } else {
    document.addEventListener('DOMContentLoaded', mount, { once: true })
  }

  onPrelaunchBootShellDismiss(() => {
    window.removeEventListener('resize', handleResize)
    container.remove()
  })
}

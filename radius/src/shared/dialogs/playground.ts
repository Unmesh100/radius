import { PERMISSION_POPOVER_KINDS } from '../permissions/contracts'
import type { BrowserShellChooserKind } from '../choosers/contracts'
import type { BrowserShellSecurityInterstitialKind } from '../security/contracts'

export const DIALOG_PLAYGROUND_SHOW_CHANNEL = 'browser-shell:dialog-playground:show'
export const DIALOG_PLAYGROUND_CANCEL_CHANNEL = 'browser-shell:dialog-playground:cancel'

export type DialogPlaygroundVariant = 'default' | 'stress' | 'empty'
export type DialogPlaygroundScope = 'Window modal' | 'Window popover' | 'System panel'
export type DialogPlaygroundFamily = 'Browser actions' | 'Authentication & navigation' | 'Security' | 'Permissions' | 'Device choosers' | 'Files & downloads' | 'Apps & passwords'
export type DialogPlaygroundScenario = {
  id: string
  title: string
  family: DialogPlaygroundFamily
  scope: DialogPlaygroundScope
  description: string
  source: string
  variants: readonly DialogPlaygroundVariant[]
}

// Typed maps deliberately require a playground entry when a new kind is added.
export const PLAYGROUND_SECURITY_KINDS = {
  'ssl-error': 'Certificate warning',
  'https-only-mode': 'HTTPS-only fallback',
  'insecure-form': 'Insecure form submission',
  'mixed-form': 'Mixed form submission',
  'malicious-site': 'Malicious site warning',
  'lookalike-url': 'Lookalike address warning',
  'captive-portal': 'Network sign-in notice',
} satisfies Record<BrowserShellSecurityInterstitialKind, string>

export const PLAYGROUND_CHOOSER_KINDS = {
  'client-certificate': 'Client certificate',
} satisfies Partial<Record<BrowserShellChooserKind, string>>

function scenario(
  id: string,
  title: string,
  family: DialogPlaygroundFamily,
  source: string,
  description: string,
  scope: DialogPlaygroundScope = 'Window modal',
  variants: readonly DialogPlaygroundVariant[] = ['default', 'stress'],
): DialogPlaygroundScenario {
  return { id, title, family, source, description, scope, variants }
}

export const DIALOG_PLAYGROUND_SCENARIOS: readonly DialogPlaygroundScenario[] = [
  scenario('worktree-create', 'Create worktree', 'Browser actions', 'worktrees/worktree-delete-dialog.ts', 'Text entry, required-name validation, primary and cancel actions.'),
  scenario('worktree-delete', 'Delete worktree', 'Browser actions', 'worktrees/worktree-delete-dialog.ts', 'Destructive primary button; no worktree is deleted.'),
  scenario('worktree-error', 'Worktree error', 'Browser actions', 'worktrees/worktree-delete-dialog.ts', 'Error text and expandable technical details.'),
  scenario('worktree-recovery', 'Remote recovery', 'Browser actions', 'worktrees/worktree-delete-dialog.ts', 'Three-way choice: retry, use local state, or cancel.'),
  scenario('bookmark-address', 'Edit bookmark address', 'Browser actions', 'bookmarks/bookmarks.ts', 'URL input, selection, validation and clipboard shortcuts.'),
  scenario('bookmark-folder', 'New bookmark folder', 'Browser actions', 'bookmarks/bookmarks.ts', 'Empty required field and keyboard submission.'),
  scenario('extension-install', 'Add extension', 'Browser actions', 'browser-extensions/install-dialog.ts', 'Permission list and install/cancel buttons; nothing is installed.', 'Window modal', ['default', 'stress', 'empty']),
  scenario('auth-http', 'HTTP sign-in', 'Authentication & navigation', 'auth/auth-dialogs.ts', 'Native secure fields. Test Cancel, Escape, outside click, Tab and Return. Dummy text only.'),
  scenario('auth-proxy', 'Proxy sign-in', 'Authentication & navigation', 'auth/auth-dialogs.ts', 'Proxy title, realm and host. No credentials are sent or stored.'),
  scenario('auth-retry', 'Sign-in retry', 'Authentication & navigation', 'auth/auth-dialogs.ts', 'Rejected-credentials state, focus and cancellation.'),
  scenario('external-protocol', 'Open external application', 'Authentication & navigation', 'navigation/external-protocol-dialog.ts', 'Remember-choice checkbox; no application is launched.'),
  scenario('protocol-picker', 'Choose protocol handler', 'Authentication & navigation', 'navigation/protocol-handler-picker-dialog.ts', 'Select among synthetic handlers; no links are opened.', 'Window modal', ['default', 'stress', 'empty']),
  scenario('form-repost', 'Resubmit POST form', 'Authentication & navigation', 'navigation/repost-form-dialog.ts', 'Resend versus cancel; no form data is submitted.'),
  ...Object.entries(PLAYGROUND_SECURITY_KINDS).map(([kind, title]) => scenario(
    `security-${kind}`, title, 'Security', 'security/security-interstitials.ts',
    'Production warning and decision UI with fake URLs; no security exception is saved.',
  )),
  scenario('security-ssl-strict', 'Strict transport certificate error', 'Security', 'security/security-interstitials.ts', 'Strict enforcement must not offer a proceed action.'),
  ...PERMISSION_POPOVER_KINDS.map((kind) => scenario(
    `permission-${kind}`, kind.replaceAll('-', ' '), 'Permissions', 'permissions/native-permission-popover-bridge.ts',
    'Allow, not now, outside-click and Escape. Synthetic toolbar anchor; no permission is granted.', 'Window popover',
  )),
  ...Object.entries(PLAYGROUND_CHOOSER_KINDS).map(([kind, title]) => scenario(
    `chooser-${kind}`, title, 'Device choosers', 'permissions/choosers.ts',
    'Fake entries only. Test selection, cancel, scrolling, and the empty list.', 'Window modal', ['default', 'stress', 'empty'],
  )),
  ...(['open', 'multiple', 'save', 'directory'] as const).map((kind) => scenario(
    `file-${kind}`, { open: 'Open file', multiple: 'Open multiple files', save: 'Save file', directory: 'Choose folder' }[kind],
    'Files & downloads', 'permissions/file-dialogs.ts',
    'Real OS picker. No file content is read or written; paths are discarded. Dismiss using the panel controls.', 'System panel', ['default'],
  )),
  scenario('file-write', 'Allow file changes', 'Files & downloads', 'permissions/file-dialogs.ts', 'Allow/deny presentation only; no file access is granted.'),
  ...(['dangerous', 'insecure', 'mixed-content'] as const).map((kind) => scenario(
    `download-${kind}`, `${kind} download`, 'Files & downloads', 'downloads/downloads.ts',
    'Keep/discard confirmation only; no download is started or changed.',
  )),
  scenario('pwa-install', 'Install web app', 'Apps & passwords', 'pwa/pwa-dialogs.ts', 'Install/cancel and open-after-install checkbox; nothing is installed.'),
  scenario('pwa-open', 'Open app window', 'Apps & passwords', 'pwa/pwa-dialogs.ts', 'App window versus current tab; no window is created.'),
  scenario('password-save', 'Save password', 'Apps & passwords', 'passwords/native-password-save-prompt-bridge.ts', 'Fake username, no password. Does not touch Keychain or saved credentials.', 'Window popover'),
  scenario('password-update', 'Update password', 'Apps & passwords', 'passwords/native-password-save-prompt-bridge.ts', 'Update/decline/never UI only. No credential is read or written.', 'Window popover'),
]

export interface DialogPlaygroundRequest {
  scenarioId: string
  variant: DialogPlaygroundVariant
}

// Added by the trusted browser host, never accepted from the playground page.
export interface DialogPlaygroundHostRequest extends DialogPlaygroundRequest {
  ownerBrowserTabId: number
}

/** `browserShell.dialogPlayground` in the host shell preload. */
export interface DialogPlaygroundHostApi {
  show(request: DialogPlaygroundHostRequest): Promise<DialogPlaygroundResult>
  cancel(request: { ownerBrowserTabId: number }): Promise<boolean>
}

/** `browserShell.dialogPlayground` on the playground page; the host adds the owner tab. */
export interface DialogPlaygroundPageApi {
  show(request: DialogPlaygroundRequest): Promise<DialogPlaygroundResult>
  cancel(): Promise<boolean>
}

export interface DialogPlaygroundResult {
  action: string
  selectedCount?: number
  checked?: boolean
}

export function parseDialogPlaygroundRequest(value: unknown): DialogPlaygroundRequest {
  if (!value || typeof value !== 'object') throw new Error('Invalid preview request')
  const record = value as Record<string, unknown>
  const entry = DIALOG_PLAYGROUND_SCENARIOS.find((item) => item.id === record.scenarioId)
  const variant = record.variant ?? 'default'
  if (!entry || !entry.variants.includes(variant as DialogPlaygroundVariant)) {
    throw new Error('Unknown dialog preview or variant')
  }
  return { scenarioId: entry.id, variant: variant as DialogPlaygroundVariant }
}

// Explicit projection: never return credential text, entered values, device IDs,
// certificate details or paths through the surface bridge or its diagnostics.
export function sanitizeDialogPlaygroundResult(value: unknown): DialogPlaygroundResult {
  if (typeof value === 'string') return { action: value }
  if (!value || typeof value !== 'object') return { action: 'dismiss' }
  const result = value as Record<string, unknown>
  if (typeof result.install === 'boolean') return { action: result.install ? 'install' : 'cancel', checked: result.openAfterInstall === true }
  const action = String(result.action ?? result.decision ?? result.openIn ?? 'dismiss')
  return {
    action: action === 'decision' ? String(result.decision) : action,
    ...(action === 'select-paths' && Array.isArray(result.paths) ? { selectedCount: result.paths.length } : {}),
    ...(action === 'select-path' ? { selectedCount: 1 } : {}),
    ...(typeof result.rememberChoice === 'boolean' ? { checked: result.rememberChoice } : {}),
  }
}

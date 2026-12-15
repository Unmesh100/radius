import * as React from 'react'
import { CornerDownLeft } from 'lucide-react'
import { OpenAI } from '@inspector/ui'
import { isMacKeyboard, matchesComposerAccelerator } from '@inspector/chat-core/composer-keybindings'

type ApprovalResult = void | { ok: true } | { ok: false; error: string }
type ApprovalAction = () => ApprovalResult | Promise<ApprovalResult>

/** Shared permission surface for native harnesses and legacy MCP hosts. */
export function PermissionApprovalPrompt({
  contextLabel, summary, arguments: toolArguments, reason, provider,
  onAllow, onDeny, remember, icon, argumentsLabel = 'Tool details', denyGuidanceLabel,
}: {
  contextLabel: string
  summary: string
  arguments?: Record<string, unknown>
  reason?: string
  provider?: string
  onAllow?: ApprovalAction
  onDeny?: (guidance?: string) => ReturnType<ApprovalAction>
  remember?: { label: string; description?: string; onAllow: ApprovalAction }
  icon?: React.ReactNode
  argumentsLabel?: string
  denyGuidanceLabel?: string
}) {
  const [pending, setPending] = React.useState(false)
  const [guidanceVisible, setGuidanceVisible] = React.useState(false)
  const [guidance, setGuidance] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const submitting = React.useRef(false)
  const cardRef = React.useRef<HTMLDivElement>(null)
  const isMac = isMacKeyboard()
  const submit = async (action: ApprovalAction | undefined) => {
    if (!action || submitting.current) return
    submitting.current = true
    setPending(true)
    setError(null)
    try {
      const response = await action()
      if (response?.ok === false) throw new Error(response.error)
      // Stay disabled until the host resolves this request, avoiding duplicate runs.
    } catch (cause) {
      submitting.current = false
      setPending(false)
      setError(cause instanceof Error ? cause.message : 'Failed to send your response. Please try again.')
    }
  }
  const deny = onDeny ? () => onDeny(guidance.trim() || undefined) : undefined
  // Capture at the owning composer, before TipTap handles Mod+Enter as send/
  // steer. Never install a window shortcut: another chat may be awaiting an
  // entirely different permission in the same renderer.
  React.useEffect(() => {
    const card = cardRef.current
    if (!card) return
    const scope = card.closest('[data-chat-input-drop-zone]') ?? card
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const target = event.target
      if (!(target instanceof Element)) return
      const insideCard = card.contains(target)
      const owningEditor = target.closest('[data-chat-composer-editor-row]')
      if (!insideCard && (!owningEditor || target.closest('[data-chat-input-drop-zone]') !== scope)) return
      // A button retains its own Enter behavior; a Claude guidance field must
      // not unexpectedly approve the action the user is explaining how to deny.
      const cardControl = insideCard && target.closest('button, a, input, textarea, select, [contenteditable="true"]')
      // Match repeats too so they are consumed, but never submit them. The
      // shared accelerator matcher deliberately rejects repeat=true.
      const shortcutEvent = {
        key: event.key, code: event.code, metaKey: event.metaKey,
        ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey,
        defaultPrevented: false, isComposing: false, repeat: false,
      }
      const allow = !cardControl && (
        matchesComposerAccelerator(shortcutEvent, 'CommandOrControl+Enter', isMac)
        || (target === card && matchesComposerAccelerator(shortcutEvent, 'Enter', isMac))
      )
      const action = allow ? onAllow
        : matchesComposerAccelerator(shortcutEvent, 'Escape', isMac) ? deny : undefined
      if (!action) return
      // esc from the composer waits so an open @ or / menu closes first
      if (action === deny && !insideCard && event.eventPhase === Event.CAPTURING_PHASE) return
      // Also consume while sending: a repeated shortcut must not fall through
      // to submit a preserved composer draft or send a duplicate decision.
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) void submit(action)
    }
    scope.addEventListener('keydown', handleKeyDown as EventListener, true)
    scope.addEventListener('keydown', handleKeyDown as EventListener)
    return () => {
      scope.removeEventListener('keydown', handleKeyDown as EventListener, true)
      scope.removeEventListener('keydown', handleKeyDown as EventListener)
    }
  })
  return (
    <div
      ref={cardRef}
      className="pointer-events-auto my-2 min-w-0 overflow-hidden rounded-[22px] border border-black/10 bg-white p-4 text-sm font-normal text-neutral-800 shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 dark:border-white/10 dark:bg-[#2d2d2d] dark:text-neutral-200"
      data-permission-approval-card=""
      data-provider={provider}
      aria-busy={pending || undefined}
      role="group"
      aria-label={`Tool approval: ${summary}`}
      tabIndex={0}
    >
      <div className="mb-2 flex min-w-0 items-center gap-2 text-xs leading-4 text-neutral-500 dark:text-[#a3a3a3]" title={reason}>
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">{icon ?? <OpenAI className="size-3.5" />}</span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{contextLabel}</span>
      </div>
      <p className="leading-5 [overflow-wrap:anywhere]">{summary}</p>
      {toolArguments && Object.keys(toolArguments).length > 0 ? (
        <dl className="mt-3 max-h-64 space-y-3 overflow-auto" aria-label={argumentsLabel}>
          {Object.entries(toolArguments).map(([name, value]) => (
            <div key={name} className="grid grid-cols-[minmax(0,116px)_minmax(0,1fr)] items-start gap-4">
              <dt className="leading-5 text-neutral-500 dark:text-[#a3a3a3] [overflow-wrap:anywhere]">{name}</dt>
              <dd className="min-w-0 whitespace-pre-wrap leading-5 [overflow-wrap:anywhere]">
                {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {denyGuidanceLabel && guidanceVisible ? (
        <textarea
          aria-label={denyGuidanceLabel}
          placeholder={`${denyGuidanceLabel} (optional)`}
          value={guidance}
          onChange={(event) => setGuidance(event.target.value)}
          disabled={pending}
          rows={2}
          autoFocus
          className="mt-3 w-full resize-y rounded-lg border border-black/10 bg-transparent p-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-current disabled:opacity-50 dark:border-white/10"
        />
      ) : null}
      {error ? <p role="alert" className="pt-3 text-sm text-red-600 dark:text-red-400">{error}</p> : null}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {denyGuidanceLabel && !guidanceVisible ? (
          <button type="button" disabled={pending || !onDeny} onClick={() => setGuidanceVisible(true)} className="mr-auto text-xs text-neutral-500 hover:text-neutral-800 focus-visible:outline focus-visible:outline-2 disabled:opacity-50 dark:text-[#a3a3a3] dark:hover:text-white">
            Add note
          </button>
        ) : null}
        {remember ? (
          <button type="button" disabled={pending} title={remember.description} onClick={() => { void submit(remember.onAllow) }} className="inline-flex min-h-7 items-center rounded-full border border-black/10 px-2 text-[13px] transition-colors duration-(--interaction-duration) motion-reduce:transition-none hover:bg-black/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.025] dark:hover:bg-white/10">
            {remember.label}
          </button>
        ) : null}
        <button type="button" aria-label="Deny" aria-keyshortcuts="Escape" disabled={pending || !onDeny} onClick={() => { void submit(deny) }} className="inline-flex h-7 items-center gap-1 rounded-full border border-black/10 px-2 text-[13px] transition-colors duration-(--interaction-duration) motion-reduce:transition-none hover:bg-black/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.025] dark:hover:bg-white/10">
          Deny <kbd aria-hidden="true" className="rounded-md bg-black/[0.08] px-1.5 font-sans text-xs leading-4 dark:bg-white/[0.1]">Esc</kbd>
        </button>
        <button type="button" aria-label={pending ? 'Sending…' : 'Allow once'} aria-keyshortcuts={isMac ? 'Enter Meta+Enter' : 'Enter Control+Enter'} disabled={pending || !onAllow} onClick={() => { void submit(onAllow) }} className="inline-flex h-7 items-center gap-1 rounded-full bg-neutral-900 px-2.5 text-sm text-white transition-colors duration-(--interaction-duration) motion-reduce:transition-none hover:bg-neutral-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-neutral-200 dark:text-neutral-900 dark:hover:bg-white">
          {pending ? 'Sending…' : 'Allow once'}
          <kbd aria-hidden="true" className="flex h-4 items-center gap-0.5 rounded-md bg-white/15 px-1 font-sans text-xs dark:bg-black/[0.08]">{isMac ? '⌘' : 'Ctrl'}<CornerDownLeft className="size-3" /></kbd>
        </button>
      </div>
    </div>
  )
}

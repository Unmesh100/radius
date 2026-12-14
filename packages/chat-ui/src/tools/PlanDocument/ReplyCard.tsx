import * as React from 'react'
import { CornerDownLeft } from 'lucide-react'

import type { AgentPlanAction, AgentPlanProposal } from '@inspector/chat-core'

import {
  actionCardHeadingClassName,
  actionCardPrimaryButtonClassName,
  actionCardSecondaryButtonClassName,
  actionCardSurfaceClassName,
} from '../../components/actionCardStyles'
import { useToolHostContext } from '../ToolHostContext'

export interface PlanReplyCardProps {
  markdown: string
  proposal: AgentPlanProposal
}

interface PlanReplyCardContentProps extends PlanReplyCardProps {
  planIdentity: string
}

type SubmissionState = {
  planIdentity: string
  phase: 'pending' | 'submitted'
}

function optionToneClass(isSelected: boolean): string {
  return isSelected
    ? 'bg-neutral-100 text-neutral-950 dark:bg-neutral-800 dark:text-neutral-50'
    : 'text-neutral-500 hover:bg-neutral-50 hover:text-neutral-900 dark:text-neutral-500 dark:hover:bg-neutral-900 dark:hover:text-neutral-100'
}

function optionInteractionClass(disabled: boolean, enabledCursorClass: string): string {
  return disabled ? 'cursor-not-allowed opacity-60' : enabledCursorClass
}

function optionNumberClass(isSelected: boolean): string {
  return isSelected ? 'text-neutral-400 dark:text-neutral-500' : 'text-neutral-300 dark:text-neutral-600'
}

function targetIsEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const tagName = target.tagName.toLowerCase()
  if (tagName === 'textarea' || tagName === 'input' || tagName === 'select' || tagName === 'button') return true
  return target.closest('[contenteditable="true"], [contenteditable="plaintext-only"]') !== null
}

function firstSelectedAction(proposal: AgentPlanProposal): AgentPlanAction | undefined {
  return proposal.actions.find((action) => action.primary)
    ?? proposal.actions.find((action) => action.intent !== 'dismiss')
    ?? proposal.actions[0]
}

const PlanReplyCardContent: React.FC<PlanReplyCardContentProps> = ({ markdown, proposal, planIdentity }) => {
  const { onPlanReply } = useToolHostContext()
  const defaultAction = firstSelectedAction(proposal)
  const [selectedActionId, setSelectedActionId] = React.useState(defaultAction?.id ?? '')
  const [guidance, setGuidance] = React.useState('')
  const [submission, setSubmission] = React.useState<SubmissionState | null>(null)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const submittedPlanIdentityRef = React.useRef<string | null>(null)
  const cardRef = React.useRef<HTMLDivElement | null>(null)
  const guidanceTextareaRefs = React.useRef<Record<string, HTMLTextAreaElement | null>>({})

  const currentSubmission = submission?.planIdentity === planIdentity ? submission : null
  const pending = currentSubmission?.phase === 'pending'
  const submitted = currentSubmission !== null
  const selectedAction = proposal.actions.find((action) => action.id === selectedActionId) ?? defaultAction
  const trimmedGuidance = guidance.trim()
  const disabled = pending || submitted || onPlanReply == null
  const submitDisabled = disabled || !selectedAction || (selectedAction.requiresGuidance === true && !trimmedGuidance)
  const numberedActions = React.useMemo(
    () => proposal.actions.filter((action) => action.intent !== 'dismiss'),
    [proposal.actions],
  )
  const dismissAction = proposal.actions.find((action) => action.intent === 'dismiss')

  const submitPlanReply = React.useCallback(async (action: AgentPlanAction | undefined = selectedAction) => {
    if (!action || !onPlanReply || submittedPlanIdentityRef.current === planIdentity) return
    if (action.requiresGuidance && !trimmedGuidance) return
    submittedPlanIdentityRef.current = planIdentity
    setSubmission({ planIdentity, phase: 'pending' })
    setErrorMessage(null)
    try {
      await onPlanReply({
        proposal,
        actionId: action.id,
        markdown,
        ...(action.requiresGuidance ? { guidance: trimmedGuidance } : {}),
      })
      if (submittedPlanIdentityRef.current === planIdentity) {
        setSubmission({ planIdentity, phase: 'submitted' })
      }
    } catch (error) {
      if (submittedPlanIdentityRef.current === planIdentity) {
        submittedPlanIdentityRef.current = null
        setSubmission(null)
        setErrorMessage(error instanceof Error ? error.message : String(error))
      }
    }
  }, [markdown, onPlanReply, planIdentity, proposal, selectedAction, trimmedGuidance])

  const focusPlanReplyCard = React.useCallback(() => {
    const card = cardRef.current
    if (!card || card.contains(document.activeElement)) return
    card.focus({ preventScroll: true })
  }, [])

  React.useLayoutEffect(() => {
    focusPlanReplyCard()
    const frame = window.requestAnimationFrame(focusPlanReplyCard)
    return () => window.cancelAnimationFrame(frame)
  }, [focusPlanReplyCard, planIdentity])

  React.useEffect(() => {
    const handleSurfaceFocus = () => focusPlanReplyCard()
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'hidden') focusPlanReplyCard()
    }

    window.addEventListener('focus', handleSurfaceFocus)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('focus', handleSurfaceFocus)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [focusPlanReplyCard, planIdentity])

  const selectRelativeAction = React.useCallback((direction: 1 | -1) => {
    if (disabled || numberedActions.length <= 1) return
    const currentIndex = numberedActions.findIndex((action) => action.id === selectedAction?.id)
    const normalizedIndex = currentIndex >= 0 ? currentIndex : 0
    const nextAction = numberedActions[
      (normalizedIndex + direction + numberedActions.length) % numberedActions.length
    ]
    if (nextAction) setSelectedActionId(nextAction.id)
  }, [disabled, numberedActions, selectedAction?.id])

  const handleGuidanceKeyDown = React.useCallback((
    event: React.KeyboardEvent<HTMLTextAreaElement>,
    action: AgentPlanAction,
  ) => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing) return
    if (
      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.repeat
    ) {
      event.preventDefault()
      event.currentTarget.blur()
      cardRef.current?.focus({ preventScroll: true })
      selectRelativeAction(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    void submitPlanReply(action)
  }, [selectRelativeAction, submitPlanReply])

  const handleCardKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.nativeEvent.isComposing
      || event.shiftKey
      || event.metaKey
      || event.ctrlKey
      || event.altKey
      || event.repeat
    ) return

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (targetIsEditable(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      selectRelativeAction(event.key === 'ArrowDown' ? 1 : -1)
      return
    }

    if (event.key !== 'Enter' || targetIsEditable(event.target)) return
    if (selectedAction?.requiresGuidance === true && !trimmedGuidance) {
      event.preventDefault()
      event.stopPropagation()
      guidanceTextareaRefs.current[selectedAction.id]?.focus()
      return
    }
    if (submitDisabled) return
    event.preventDefault()
    event.stopPropagation()
    void submitPlanReply()
  }, [selectRelativeAction, selectedAction, submitDisabled, submitPlanReply, trimmedGuidance])

  return (
    <div
      ref={cardRef}
      className={`pointer-events-auto w-full focus:outline-none ${actionCardSurfaceClassName}`}
      data-plan-reply-card=""
      role="group"
      aria-label={proposal.interaction === 'blocking-current-turn' ? 'Approve plan' : 'Implement plan'}
      tabIndex={-1}
      onKeyDown={handleCardKeyDown}
    >
      <div className="px-1 pb-1.5">
        <div className={actionCardHeadingClassName}>
          {proposal.interaction === 'blocking-current-turn' ? 'Approve plan?' : 'Implement plan?'}
        </div>
      </div>

      {errorMessage ? (
        <div className="mb-2 rounded-lg bg-red-50 px-2.5 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
          {errorMessage}
        </div>
      ) : null}

      <div className="space-y-1">
        {numberedActions.map((action, index) => {
          const selected = action.id === selectedAction?.id
          if (action.requiresGuidance) {
            return (
              <label
                key={action.id}
                className={`group flex min-h-8 items-start gap-2 rounded-md px-2 py-1 text-left transition-colors ${optionToneClass(selected)} ${optionInteractionClass(disabled, 'cursor-text')}`}
              >
                <span className={`mt-0.5 w-4 shrink-0 text-[15px] tabular-nums ${optionNumberClass(selected)}`}>
                  {index + 1}.
                </span>
                <textarea
                  ref={(element) => {
                    guidanceTextareaRefs.current[action.id] = element
                  }}
                  aria-label={action.label}
                  value={guidance}
                  onFocus={() => setSelectedActionId(action.id)}
                  onChange={(event) => {
                    setGuidance(event.currentTarget.value)
                    setSelectedActionId(action.id)
                  }}
                  onKeyDown={(event) => handleGuidanceKeyDown(event, action)}
                  disabled={disabled}
                  rows={1}
                  placeholder={`${action.label} — tell the agent what to change`}
                  data-plan-guidance-input=""
                  className="min-h-5 w-full resize-none overflow-hidden border-0 bg-transparent p-0 text-sm leading-5 text-neutral-900 outline-none placeholder:text-neutral-400 disabled:cursor-not-allowed dark:text-neutral-100 dark:placeholder:text-neutral-600"
                />
              </label>
            )
          }
          return (
            <button
              key={action.id}
              type="button"
              onClick={() => {
                setSelectedActionId(action.id)
                void submitPlanReply(action)
              }}
              disabled={disabled}
              className={`group flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left transition-colors ${optionToneClass(selected)} ${optionInteractionClass(disabled, 'cursor-pointer')}`}
            >
              <span className={`w-4 shrink-0 text-[15px] tabular-nums ${optionNumberClass(selected)}`}>
                {index + 1}.
              </span>
              <span className="min-w-0 flex-1 truncate text-[14px]">{action.label}</span>
            </button>
          )
        })}
      </div>

      <div className="mt-1.5 flex items-center justify-end gap-1.5">
        {dismissAction ? (
          <button
            type="button"
            onClick={() => void submitPlanReply(dismissAction)}
            disabled={disabled}
            className={actionCardSecondaryButtonClassName}
          >
            {dismissAction.label}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void submitPlanReply()}
          disabled={submitDisabled}
          className={actionCardPrimaryButtonClassName}
        >
          <span>{pending ? 'Submitting...' : selectedAction?.label ?? 'Submit'}</span>
          <CornerDownLeft className="size-3.5 opacity-70" />
        </button>
      </div>
    </div>
  )
}

export const PlanReplyCard: React.FC<PlanReplyCardProps> = ({ markdown, proposal }) => {
  const planIdentity = JSON.stringify([proposal.proposalId, markdown])
  return (
    <PlanReplyCardContent
      key={planIdentity}
      markdown={markdown}
      proposal={proposal}
      planIdentity={planIdentity}
    />
  )
}

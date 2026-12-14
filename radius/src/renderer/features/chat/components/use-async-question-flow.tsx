import * as React from 'react'
import type { AgentRunEntry, AssistantItem } from '@inspector/chat-core'
import { QuestionPrompt, type AsyncQuestionControls, type QuestionPromptDrafts } from '@inspector/chat-ui/tools'
import { asyncQuestionReplyText, collectAsyncQuestions, findPendingAsyncQuestion, type PendingAsyncQuestion } from './async-question-model'

// Codex Desktop 26.928 uses this timeout only while the turn is in progress.
export const ASYNC_QUESTION_AUTO_COLLAPSE_MS = 30_000

type QuestionTarget = { conversationId: string; question: PendingAsyncQuestion; focusRequest?: number }
const sameItem = (a: AssistantItem, b: AssistantItem) => a.runId === b.runId && a.segmentId === b.segmentId
const scopedKey = (conversationId: string, question: PendingAsyncQuestion) => JSON.stringify([conversationId, question.key])

export function useAsyncQuestionFlow({ conversationId, agentRuns, activeTurnId, isStreaming, onSend }: {
  conversationId: string
  agentRuns: readonly AgentRunEntry[]
  activeTurnId: string | null
  isStreaming: boolean
  onSend: (text: string, expectedTurnId: string) => Promise<void>
}) {
  const [collapsed, setCollapsed] = React.useState<ReadonlySet<string>>(() => new Set())
  const [answered, setAnswered] = React.useState<ReadonlySet<string>>(() => new Set())
  const [interacted, setInteracted] = React.useState<ReadonlySet<string>>(() => new Set())
  const [opened, setOpened] = React.useState<QuestionTarget | null>(null)
  const [replyTarget, setReplyTarget] = React.useState<QuestionTarget | null>(null)
  const [hoverRevision, refreshHoverDeadline] = React.useReducer((value: number) => value + 1, 0)
  const focusRequest = React.useRef(0)
  const drafts = React.useRef(new Map<string, QuestionPromptDrafts>())
  // Acceptance and persistence are separate. Retrying persistence must not resend.
  const delivered = React.useRef(new Set<string>())
  const previousQuestions = React.useRef<readonly PendingAsyncQuestion[]>([])
  const questions = React.useMemo(() => collectAsyncQuestions(agentRuns, previousQuestions.current), [agentRuns])
  React.useLayoutEffect(() => { previousQuestions.current = questions }, [questions])
  const handled = React.useMemo(() => new Set(questions.filter((question) => {
    const key = scopedKey(conversationId, question)
    return collapsed.has(key) || answered.has(key)
  }).map((question) => question.key)), [answered, collapsed, conversationId, questions])
  const questionTurnId = isStreaming ? activeTurnId : null
  const discovered = findPendingAsyncQuestion(questions, questionTurnId, handled)
  const explicit = opened?.conversationId === conversationId
    ? questions.find((question) => question.key === opened.question.key && question.turnId === questionTurnId && question.item.questionResolution !== 'answered'
      && !answered.has(scopedKey(conversationId, question))) ?? null : null
  // Preserve retries only while the same originating turn remains active.
  const replying = replyTarget?.conversationId === conversationId && replyTarget.question.turnId === questionTurnId
    ? replyTarget.question : null
  const pending = replying ?? explicit ?? discovered
  const pendingKey = pending ? scopedKey(conversationId, pending) : null
  const pendingItemKey = pending?.key

  const collapse = React.useCallback(() => {
    if (!pendingItemKey || !pendingKey) return
    setCollapsed((current) => new Set([...current, pendingKey]))
    setOpened((current) => current?.conversationId === conversationId && current.question.key === pendingItemKey ? null : current)
    setReplyTarget((current) => current?.conversationId === conversationId && current.question.key === pendingItemKey ? null : current)
  }, [conversationId, pendingItemKey, pendingKey])
  const onInteract = React.useCallback(() => {
    if (!pendingKey) return
    setInteracted((current) => current.has(pendingKey) ? current : new Set([...current, pendingKey]))
  }, [pendingKey])
  const onDraftsChange = React.useCallback((value: QuestionPromptDrafts) => {
    if (!pendingKey) return
    drafts.current.set(pendingKey, value)
    if (Object.values(value).some((draft) => draft.chosen.length || draft.other.length)) onInteract()
  }, [onInteract, pendingKey])
  const keepOpen = Boolean(replying || explicit || (pendingKey && interacted.has(pendingKey)))
  React.useEffect(() => {
    if (!pendingKey || keepOpen || !isStreaming) return
    const timer = window.setTimeout(collapse, ASYNC_QUESTION_AUTO_COLLAPSE_MS)
    return () => window.clearTimeout(timer)
  }, [collapse, hoverRevision, isStreaming, keepOpen, pendingKey])

  const reply = React.useCallback(async (answers: Record<string, string> | null) => {
    if (!pending || !pendingKey) return
    if (!answers) { collapse(); return }
    setReplyTarget({ conversationId, question: pending })
    if (!delivered.current.has(pendingKey)) {
      await onSend(asyncQuestionReplyText(pending.item, answers), pending.turnId)
      delivered.current.add(pendingKey)
    }
    const response = await window.browserShell.chatQuestionResolve({
      conversationId, turnId: pending.turnId, itemId: pending.item.segmentId, resolution: 'answered',
    })
    if (!response.ok) throw new Error(response.error)
    setAnswered((current) => new Set([...current, pendingKey]))
    drafts.current.delete(pendingKey)
    setReplyTarget((current) => current?.conversationId === conversationId && current.question.key === pending.key ? null : current)
    setOpened((current) => current?.conversationId === conversationId && current.question.key === pending.key ? null : current)
  }, [collapse, conversationId, onSend, pending, pendingKey])

  const controls = React.useMemo<AsyncQuestionControls>(() => ({
    open: (item) => {
      const question = questions.find((candidate) => sameItem(candidate.item, item))
      if (!question || question.turnId !== questionTurnId || question.item.questionResolution === 'answered' || answered.has(scopedKey(conversationId, question))) return
      // Do not replace an answer while it is being delivered or retried.
      if (replying && !sameItem(replying.item, item)) return
      setOpened({ conversationId, question, focusRequest: ++focusRequest.current })
    },
    state: (item) => {
      const question = questions.find((candidate) => sameItem(candidate.item, item))
      if (item.questionResolution === 'answered' || question?.item.questionResolution === 'answered'
        || (question && answered.has(scopedKey(conversationId, question)))) return 'answered'
      if (!question || question.turnId !== questionTurnId) return 'unavailable'
      return pending && sameItem(pending.item, item) ? 'open' : 'pending'
    },
  }), [answered, conversationId, pending, questions, questionTurnId, replying])

  return {
    pending,
    controls,
    content: pending && pendingKey ? <QuestionPrompt
      key={pendingKey}
      promptId={pendingKey}
      questions={pending.item.asyncQuestions ?? []}
      autoFocus={false}
      focusRequest={opened?.conversationId === conversationId && opened.question.key === pending.key ? opened.focusRequest : undefined}
      initialDrafts={drafts.current.get(pendingKey)}
      onDraftsChange={onDraftsChange}
      onInteract={onInteract}
      onPointerEnter={refreshHoverDeadline}
      onReply={reply}
    /> : null,
  }
}

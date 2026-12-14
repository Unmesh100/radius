import type { AgentRunEntry, AssistantItem } from '@inspector/chat-core'
import { asyncQuestionItemId, serializeAsyncQuestionReplies } from '@shared/chat/async-question-replies'

export interface PendingAsyncQuestion {
  key: string
  turnId: string
  item: AssistantItem
}

// Updates to ordinary text must not invalidate every question control in
// the transcript. Reuse the last list until an item or its owning turn changes.
export function collectAsyncQuestions(
  runs: readonly AgentRunEntry[],
  previous: readonly PendingAsyncQuestion[] = [],
): readonly PendingAsyncQuestion[] {
  let next: PendingAsyncQuestion[] | undefined
  let index = 0
  for (const run of runs) {
    const turnId = run.turnId
    if (!turnId) continue
    for (const item of run.items) {
      if (item.kind !== 'assistant' || !item.isFinal || !item.asyncQuestions?.length) continue
      const prior = previous[index]
      if (prior?.turnId === turnId && prior.item === item) {
        next?.push(prior)
      } else {
        next ??= previous.slice(0, index)
        next.push({ key: `${turnId}:${item.segmentId}`, turnId, item })
      }
      index++
    }
  }
  return next ?? (index === previous.length ? previous : previous.slice(0, index))
}

/** Only the originating active turn can solicit an async answer. */
export function findPendingAsyncQuestion(
  questions: readonly PendingAsyncQuestion[],
  activeTurnId: string | null,
  handled: ReadonlySet<string>,
): PendingAsyncQuestion | null {
  return questions.find(question => question.turnId === activeTurnId
    && !question.item.questionResolution && !handled.has(question.key)) ?? null
}

export function asyncQuestionReplyText(item: AssistantItem, answers: Record<string, string>): string {
  return serializeAsyncQuestionReplies((item.asyncQuestions ?? []).map((question, index) => {
    const answer = answers[question.answerKey ?? question.question]?.trim()
    if (!answer) throw new Error('Answer every question before sending.')
    return { questionItemId: asyncQuestionItemId(item.segmentId, index), question: question.question, answer }
  }))
}

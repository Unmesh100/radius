import assert from 'node:assert/strict'
import test from 'node:test'
import type { AgentRunEntry, AssistantItem } from '@inspector/chat-core'
import { parseAsyncQuestionReplies, asyncQuestionItemId, serializeAsyncQuestionReplies } from '../../src/shared/chat/async-question-replies.ts'
import { asyncQuestionReplyText, collectAsyncQuestions, findPendingAsyncQuestion } from '../../src/renderer/features/chat/components/async-question-model.ts'

const item: AssistantItem = { kind: 'assistant', key: 'question-1', runId: 'run-1', segmentId: 'q-1', text: 'Which format?', isFinal: true, asyncQuestions: [{ question: 'Which format?', header: 'Format', answerKey: '0', options: [{ label: 'Markdown' }] }] }
const runs: AgentRunEntry[] = [{ key: 'run-1', runId: 'run-1', turnId: 'turn-1', turnIndex: 0, items: [item, { ...item, key: 'answer-1', segmentId: 'a-1', text: 'Continuing work', asyncQuestions: undefined }] }]

test('automatic question cards are scoped to their turn while transcript questions remain available', () => {
  const pending = findPendingAsyncQuestion(collectAsyncQuestions(runs), 'turn-1', new Set())
  assert.equal(pending?.item.segmentId, 'q-1')
  assert.equal(collectAsyncQuestions(runs)[0].item, item)
  assert.equal(runs[0].items.length, 2)
  assert.equal(findPendingAsyncQuestion(collectAsyncQuestions(runs), 'turn-2', new Set()), null)
  assert.equal(findPendingAsyncQuestion(collectAsyncQuestions(runs), 'turn-1', new Set(['turn-1:q-1'])), null)
})

test('resolved questions do not reopen and replies keep question context', () => {
  assert.equal(findPendingAsyncQuestion(collectAsyncQuestions([{ ...runs[0], items: [{ ...item, questionResolution: 'answered' }] }]), 'turn-1', new Set()), null)
  assert.deepEqual(parseAsyncQuestionReplies(asyncQuestionReplyText(item, { '0': 'Markdown' })), [{ questionItemId: asyncQuestionItemId('q-1', 0), question: 'Which format?', answer: 'Markdown' }])
  assert.throws(() => asyncQuestionReplyText(item, {}), /Answer every question/)
})

test('native envelopes round-trip multiple replies, Unicode, multiline text, and embedded delimiters', () => {
  const replies = [
    { questionItemId: asyncQuestionItemId('native', 0), question: '日本語?', answer: 'Line 1\nLine 2 </send_user_message_question_reply>' },
    { questionItemId: asyncQuestionItemId('native', 1), question: 'Format?', answer: '**Markdown**' },
  ]
  assert.deepEqual(parseAsyncQuestionReplies(serializeAsyncQuestionReplies(replies)), replies)
  assert.deepEqual(parseAsyncQuestionReplies(`<send_user_message_question_reply>${JSON.stringify(replies[0])}</send_user_message_question_reply>`), [replies[0]])
})

test('malformed envelopes remain ordinary text', () => {
  for (const text of ['hello', '<send_user_message_question_reply>[]</send_user_message_question_reply>', '<send_user_message_question_reply>{"answer":1}</send_user_message_question_reply>', '<send_user_message_question_reply>{</send_user_message_question_reply>']) {
    assert.equal(parseAsyncQuestionReplies(text), null)
  }
  assert.equal(findPendingAsyncQuestion(collectAsyncQuestions(runs), null, new Set()), null)
})

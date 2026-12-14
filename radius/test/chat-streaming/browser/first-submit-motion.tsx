/// <reference types="vite/client" />
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { useRef } from 'react'
import type { ChatMessage } from '@inspector/contracts'
import { ChatScrollableTranscript } from '../../../../packages/chat-ui/src/shells/ChatScrollableTranscript'
import { buildUserMessageEntries, type UserMessageEntry } from '../../../src/renderer/features/chat/components/chat-surface.helpers'
import { positionFirstMessageEntrance } from '../../../src/renderer/internal-pages/chat/first-message-entrance'
import { useInputFrameHeightVar } from '../../../src/renderer/features/chat/host/hooks/use-input-frame-height-var'
import '../../../src/renderer/shared/styles/browser-shell.css'

const root = createRoot(document.getElementById('root')!)
const nextFrame = () => new Promise(requestAnimationFrame)
const rowSelector = '[data-chat-turn-group]'
const bubbleSelector = '[data-test-user-message]'
const messageFrame = () => document.querySelector<HTMLElement>(bubbleSelector)!.parentElement!

function ComposerFixture({ stage }: { stage: number }) {
  const surfaceRef = useRef<HTMLDivElement>(null)
  const inputFrameRef = useRef<HTMLDivElement>(null)
  useInputFrameHeightVar({ surfaceRef, inputFrameRef, isFullscreen: true })
  return (
    <div ref={surfaceRef} className={`internal-chat-surface${stage === 0 ? ' internal-chat-surface--start' : ''}`}
      data-browser-shell-chat-presentation="fullscreen"
      style={{ position: 'relative', height: innerHeight, width: 640 }}>
      {stage < 4 && <div className={stage === 0 ? 'internal-chat-start-screen internal-chat-start-screen--settled' : 'internal-chat-start-screen internal-chat-start-screen--exiting'}>
        <div className="internal-chat-start-greeting"><div className="internal-chat-start-logo" /></div>
      </div>}
      <div ref={inputFrameRef} data-chat-input-frame style={{ position: 'absolute', bottom: 0, width: 640 }}>
        <div data-chat-input-drop-zone>
          <div data-chat-input-shell style={{ height: stage < 2 ? 139 : 116.5 }} />
          {stage === 0 && <div style={{ height: 40 }}>Work in a project</div>}
          {stage === 3 && <div style={{ height: 60 }}>Attached context</div>}
        </div>
      </div>
    </div>
  )
}

async function runComposerMotion() {
  const samples = []
  // Remove project controls, clear the multi-line draft, add context, then
  // unmount the greeting. The bottom edge must stay anchored at every step.
  for (const stage of [0, 1, 2, 3, 4]) {
    if (stage === 1) document.documentElement.setAttribute('data-internal-chat-start-transition', 'true')
    if (stage === 4) document.documentElement.removeAttribute('data-internal-chat-start-transition')
    flushSync(() => root.render(<ComposerFixture stage={stage} />))
    await nextFrame()
    await nextFrame()
    const frame = document.querySelector<HTMLElement>('[data-chat-input-frame]')!
    const surface = frame.closest<HTMLElement>('.internal-chat-surface')!
    const bounds = frame.getBoundingClientRect()
    const style = getComputedStyle(frame)
    samples.push({
      height: bounds.height,
      bottom: bounds.bottom,
      transform: style.transform,
      transition: style.transition,
      inset: getComputedStyle(surface).getPropertyValue('--chat-start-greeting-bottom-inset'),
      animating: frame.getAnimations().length > 0,
    })
  }
  return samples
}

function render(entries: UserMessageEntry[], submitted: boolean) {
  flushSync(() => root.render(
    <div className="internal-chat-surface" data-browser-shell-chat-presentation="fullscreen"
      style={{ width: 640, height: innerHeight }}>
      <ChatScrollableTranscript
        userMessageEntries={entries}
        agentRunEntries={[]}
        isStreaming={entries.length > 0}
        isAwaitingAgentEvent={entries.length > 0}
        sessionLifecycle={submitted ? { phase: 'submitted', activeTurnIndex: 0 } : undefined}
        renderUserMessage={(entry) => <div data-test-user-message style={{ padding: 12 }}>{entry.text}</div>}
        renderAgentItem={() => null}
        visualStyle="inline-start"
        containOffscreenTurnGroups={false}
        virtualizeTurnGroups={{}}
        suppressEmptyState
      />
    </div>,
  ))
}

function styles() {
  const row = document.querySelector<HTMLElement>(rowSelector)!
  const bubble = messageFrame()
  const rect = bubble.getBoundingClientRect()
  const transform = new DOMMatrix(getComputedStyle(bubble).transform)
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
  const response = row.querySelector<HTMLElement>('[data-chat-agent-response]')!
  return {
    responseVisibility: getComputedStyle(response).visibility,
    responseOpacity: Number(getComputedStyle(response).opacity),
    responseDisplay: getComputedStyle(response).display,
    responseHeight: response.getBoundingClientRect().height,
    responseChildVisibility: response.firstElementChild ? getComputedStyle(response.firstElementChild).visibility : null,
    responseText: response.textContent,
    opacity: Number(getComputedStyle(row).opacity) * Number(getComputedStyle(bubble).opacity),
    transforms: [getComputedStyle(row).transform, getComputedStyle(bubble).transform],
    top: rect.top,
    translationY: transform.m42,
    scale: [transform.a, transform.d],
    visibleAcrossPage: bubble.contains(hit),
  }
}

// Real transcript, message projection, and CSS. Pause at explicit animation
// times so a fast CPU cannot skip the frame where a second fade would start.
Object.assign(window, {
  runComposerMotion,
  runFirstSubmitMotion: async (confirmAt: number) => {
    document.documentElement.removeAttribute('data-internal-chat-start-transition')
    render([], false)
    await nextFrame()
    const pending: UserMessageEntry = {
      key: 'client-first', text: 'First message', messageIndex: 0, turnIndex: 0,
      contentAsHTML: false, imageAttachments: [],
    }
    document.documentElement.setAttribute('data-internal-chat-start-transition', 'true')
    render([pending], true)
    const row = document.querySelector(rowSelector)!
    const bubble = messageFrame()
    const sourceTop = innerHeight * 0.55
    positionFirstMessageEntrance(bubble, sourceTop)
    const responseFrame = row.querySelector<HTMLElement>('[data-chat-agent-response]')!
    // Thinking has its own infinite shimmer; only seek the two entrance effects.
    const entranceAnimations = () => [...bubble.getAnimations(), ...responseFrame.getAnimations()]
    const animations = entranceAnimations()
    const timings = bubble.getAnimations().map((animation) => ({
      duration: animation.effect!.getTiming().duration,
      delay: animation.effect!.getTiming().delay,
      easing: getComputedStyle(bubble).animationTimingFunction,
    }))
    const milliseconds = (token: string) => Number.parseFloat(token) * (token.trim().endsWith('ms') ? 1 : 1000)
    const duration = milliseconds(getComputedStyle(bubble).getPropertyValue('--internal-chat-start-motion-duration'))
    const fadeDuration = milliseconds(getComputedStyle(bubble).getPropertyValue('--interaction-duration'))
    const responseTimings = responseFrame.getAnimations().map(animation => animation.effect!.getTiming())
    for (const animation of animations) animation.pause()
    const path = []
    for (const time of [0, duration / 4, duration / 2, duration * 3 / 4, duration - 1, duration,
      duration + fadeDuration / 4, duration + fadeDuration / 2, duration + fadeDuration]) {
      for (const animation of animations) animation.currentTime = time
      path.push({ time, ...styles() })
    }
    for (const animation of animations) animation.currentTime = confirmAt
    const before = styles()
    const confirmed: ChatMessage = {
      id: 'server-first', role: 'user', parts: [{ type: 'text', text: pending.text }],
      metadata: { clientMessageId: pending.key },
    }
    render(buildUserMessageEntries([confirmed]), true)
    const sameRow = row === document.querySelector(rowSelector)
    const sameBubble = bubble === messageFrame()
    const afterConfirmation = styles()
    document.documentElement.removeAttribute('data-internal-chat-start-transition')
    render(buildUserMessageEntries([confirmed]), false)
    const afterCleanup = styles()
    const afterAnimations = entranceAnimations()
    // An animation past its end time can leave getAnimations(); no new
    // animation may replace it when acceptance or cleanup commits.
    const sameAnimations = afterAnimations.every((animation) => animations.includes(animation))
    for (const animation of afterAnimations) animation.finish()
    await nextFrame()
    const settled = styles()
    // A later host render must not replay the entrance either.
    render(buildUserMessageEntries([confirmed]), false)
    await nextFrame()
    const final = styles()
    render([...buildUserMessageEntries([confirmed]), {
      ...pending, key: 'client-second', text: 'Second message', messageIndex: 1, turnIndex: 1,
    }], false)
    const historicalRowClips = getComputedStyle(
      document.querySelector<HTMLElement>('[data-chat-virtual-row]')!,
    ).overflow === 'clip'
    const result = {
      confirmAt, height: innerHeight, sourceTop, path,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
      duration, fadeDuration, timings, responseTimings, sameRow, sameBubble, sameAnimations, historicalRowClips,
      before, afterConfirmation, afterCleanup, settled, final,
    }
    document.documentElement.removeAttribute('data-internal-chat-start-transition')
    return result
  },
})

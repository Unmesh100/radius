// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ToolItem } from '@inspector/chat-core'
import { PermissionApprovalCard } from '../PermissionApproval'
import { ToolHostProvider } from '../ToolHostContext'
import { McpTool } from '../Mcp/Container'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cleanups: Array<() => void> = []
beforeEach(() => { vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel') })
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); vi.restoreAllMocks() })

it.each([
  { error: 'user rejected MCP tool call' },
  { error: { message: 'user rejected MCP tool call' } },
  { error: 'user rejected MCP tool call', content: [{ type: 'text', text: 'Additional tool output' }] },
])('a rejected MCP call displays its actual failure reason when expanded: %j', async (result) => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  cleanups.push(() => { act(() => root.unmount()); container.remove() })
  const item: ToolItem = {
    kind: 'tool', key: 'rejected-call', runId: 'run', callId: 'rejected-call', label: 'Search notes',
    toolName: 'mcp__fixture__search_notes', status: 'completed',
    tool: { kind: 'unknown', protocol: 'mcp', mcp: { serverId: 'fixture', toolName: 'search_notes' } },
  }
  act(() => root.render(<ToolHostProvider value={{}}><McpTool item={item} payload={{ result }} /></ToolHostProvider>))
  const row = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Failed'))!
  expect(row).toBeDefined()
  await act(async () => row.click())
  expect(container.textContent).toContain('user rejected MCP tool call')
  if ('content' in result) expect(container.textContent).toContain('Additional tool output')
})

function mcpItem(permissionId = 'mcp-permission'): ToolItem {
  return {
    kind: 'tool', key: permissionId, runId: 'run', callId: permissionId, label: 'MCP approval', toolName: 'CodexMcpApproval', status: 'pending',
    permissionRequest: {
      permissionId, requestId: 'request', provider: 'codex', summary: 'Allow fixture to run search_notes?', defaultToNo: true,
      details: { reason: 'Search your notes', mcp: { serverName: 'fixture', arguments: { query: 'synthetic', limit: 3 } } },
      decisions: [{ id: 'allow_once', label: 'Run' }, { id: 'deny', label: 'Skip' }],
    },
  }
}

function renderMcp(reply?: ReturnType<typeof vi.fn>, initial = mcpItem()) {
  const container = document.createElement('div')
  container.setAttribute('data-chat-input-drop-zone', '')
  document.body.append(container)
  const root = createRoot(container)
  const render = (item: ToolItem) => act(() => root.render(<ToolHostProvider value={{ onPermissionReply: reply }}><PermissionApprovalCard item={item} /></ToolHostProvider>))
  render(initial)
  cleanups.push(() => { act(() => root.unmount()); container.remove() })
  return {
    container, render,
    button: (text: string) => [...container.querySelectorAll('button')].find((button) => (button.getAttribute('aria-label') ?? button.textContent?.trim()) === text)!,
  }
}

it('renders Codex-style MCP context with visible argument rows and Allow once/Deny', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container, button } = renderMcp(reply)
  expect(container.querySelector('[data-permission-approval-card]')).not.toBeNull()
  expect(container.textContent).not.toContain('Run MCP Tool')
  expect(container.textContent).toContain('fixture')
  expect(container.textContent).toContain('search_notes')
  expect(container.querySelector('[title="Search your notes"]')).not.toBeNull()
  const argumentsList = container.querySelector('dl[aria-label="MCP tool arguments"]')!
  expect([...argumentsList.querySelectorAll('dt')].map(entry => entry.textContent)).toEqual(['query', 'limit'])
  expect([...argumentsList.querySelectorAll('dd')].map(entry => entry.textContent)).toEqual(['synthetic', '3'])
  expect(container.querySelector('[aria-expanded]')).toBeNull()
  expect(container.textContent).not.toContain('Run Everything')
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(reply).not.toHaveBeenCalled()
  await act(async () => button('Allow once').click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'mcp-permission', requestId: 'request', decision: 'allow_once' })
  expect(button('Deny').disabled).toBe(true)
  expect(button('Sending…').disabled).toBe(true)
})

it('Deny sends denial and does not run the MCP tool', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { button } = renderMcp(reply)
  await act(async () => button('Deny').click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'mcp-permission', requestId: 'request', decision: 'deny' })
})

it('does not take focus from the composer or approve from a global keypress', () => {
  const composer = document.createElement('textarea')
  document.body.append(composer)
  composer.focus()
  cleanups.push(() => composer.remove())
  const reply = vi.fn()
  renderMcp(reply)
  expect(document.activeElement).toBe(composer)
  act(() => composer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(reply).not.toHaveBeenCalled()
})

it.each([
  ['Enter', 'allow_once'],
  ['Escape', 'deny'],
])('the focused approval card handles %s as %s', async (key, decision) => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container } = renderMcp(reply)
  const card = container.querySelector<HTMLElement>('[data-permission-approval-card]')!
  card.focus()
  await act(async () => card.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'mcp-permission', requestId: 'request', decision })
})

it('Cmd+Enter approves the focused command card once', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const item = commandItem()
  item.permissionRequest!.details = { command: "printf 'approval-shortcut-ok\\n'", cwd: '/tmp' }
  const { container } = renderMcp(reply, item)
  const card = container.querySelector<HTMLElement>('[data-permission-approval-card]')!
  card.focus()
  await act(async () => card.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', metaKey: true, bubbles: true, cancelable: true,
  })))
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'command-permission', requestId: 'request', decision: 'allow_once' })
})

it('Cmd+Enter from the owning composer approves without submitting or losing its draft', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container } = renderMcp(reply, commandItem())
  const composer = document.createElement('textarea')
  composer.value = 'Keep this draft'
  composer.setAttribute('data-chat-composer-editor-row', '')
  container.append(composer)
  composer.focus()
  const submitDraft = vi.fn()
  composer.addEventListener('keydown', submitDraft)
  const event = new KeyboardEvent('keydown', {
    key: 'Enter', metaKey: true, bubbles: true, cancelable: true,
  })
  await act(async () => composer.dispatchEvent(event))
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'command-permission', requestId: 'request', decision: 'allow_once' })
  expect(submitDraft).not.toHaveBeenCalled()
  expect(event.defaultPrevented).toBe(true)
  expect(composer.value).toBe('Keep this draft')
  expect(document.activeElement).toBe(composer)
})

it('Cmd+Enter from another surface cannot approve this command', async () => {
  const reply = vi.fn()
  renderMcp(reply, commandItem())
  const otherSurface = document.createElement('div')
  otherSurface.setAttribute('data-chat-input-drop-zone', '')
  const composer = document.createElement('textarea')
  otherSurface.append(composer)
  document.body.append(otherSurface)
  cleanups.push(() => otherSurface.remove())
  composer.focus()
  await act(async () => composer.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', metaKey: true, bubbles: true, cancelable: true,
  })))
  expect(reply).not.toHaveBeenCalled()
})

it('Escape in the owning composer denies exactly once without clearing the draft', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container } = renderMcp(reply, commandItem())
  const editor = document.createElement('div')
  editor.setAttribute('data-chat-composer-editor-row', '')
  const composer = document.createElement('div')
  composer.contentEditable = 'true'
  composer.textContent = 'Keep this draft'
  editor.append(composer)
  container.append(editor)
  const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => composer.dispatchEvent(key))
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'command-permission', requestId: 'request', decision: 'deny' })
  expect(key.defaultPrevented).toBe(true)
  expect(composer.textContent).toBe('Keep this draft')
})

it('Escape closes an open composer menu without denying', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container } = renderMcp(reply, commandItem())
  const editor = document.createElement('div')
  editor.setAttribute('data-chat-composer-editor-row', '')
  const composer = document.createElement('div')
  editor.append(composer)
  container.append(editor)
  let menuOpen = true
  // stands in for the @ / slash suggestion menu, which handles esc in the editor
  composer.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menuOpen) return
    menuOpen = false
    event.preventDefault()
    event.stopPropagation()
  })
  const escape = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => composer.dispatchEvent(escape()))
  expect(menuOpen).toBe(false)
  expect(reply).not.toHaveBeenCalled()
  await act(async () => composer.dispatchEvent(escape()))
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'command-permission', requestId: 'request', decision: 'deny' })
})

it.each([
  { key: 'Enter' },
  { key: 'Enter', metaKey: true, repeat: true },
  { key: 'Enter', metaKey: true, isComposing: true },
  { key: 'Enter', metaKey: true, shiftKey: true },
  { key: 'Enter', metaKey: true, altKey: true },
  { key: 'Enter', ctrlKey: true },
  { key: 'Escape', metaKey: true },
])('does not reinterpret ordinary typing or unrelated chords in the composer: %j', (init) => {
  const reply = vi.fn()
  const { container } = renderMcp(reply, commandItem())
  const composer = document.createElement('textarea')
  composer.setAttribute('data-chat-composer-editor-row', '')
  container.append(composer)
  act(() => composer.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true })))
  expect(reply).not.toHaveBeenCalled()
})

it('Ctrl+Enter and its hint agree on non-Mac keyboards', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container, button } = renderMcp(reply, commandItem())
  expect(button('Allow once').getAttribute('aria-keyshortcuts')).toBe('Enter Control+Enter')
  expect(button('Allow once').textContent).toContain('Ctrl')
  await act(async () => container.querySelector('[data-permission-approval-card]')!.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }),
  ))
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'command-permission', requestId: 'request', decision: 'allow_once' })
})

it('does not intercept keys from unrelated controls or a portal outside the composer', () => {
  const reply = vi.fn()
  const { container } = renderMcp(reply, commandItem())
  for (const parent of [container, document.body]) {
    const input = document.createElement('input')
    parent.append(input)
    cleanups.push(() => input.remove())
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })))
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  }
  expect(reply).not.toHaveBeenCalled()
})

it('does not turn Cmd+Enter on Deny or Claude guidance into approval', async () => {
  const reply = vi.fn()
  const { container, button } = renderMcp(reply, commandItem('claude-code'))
  act(() => button('Deny').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })))
  await act(async () => button('Add note').click())
  act(() => container.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })))
  expect(reply).not.toHaveBeenCalled()
})

it('consumes a second shortcut while sending without duplicate replies, then releases its scope on unmount', async () => {
  const reply = vi.fn().mockReturnValue(new Promise(() => {}))
  const { container } = renderMcp(reply, commandItem())
  const composer = document.createElement('textarea')
  composer.setAttribute('data-chat-composer-editor-row', '')
  container.append(composer)
  const shortcut = () => new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })
  act(() => composer.dispatchEvent(shortcut()))
  const second = shortcut()
  act(() => composer.dispatchEvent(second))
  expect(reply).toHaveBeenCalledTimes(1)
  expect(second.defaultPrevented).toBe(true)
  for (const cleanup of cleanups.splice(0)) cleanup()
  const afterUnmount = shortcut()
  composer.dispatchEvent(afterUnmount)
  expect(afterUnmount.defaultPrevented).toBe(false)
  expect(reply).toHaveBeenCalledTimes(1)
})

it.each(['MacIntel', 'Win32'])('consumes held approval keys before they reach the editor on %s', (platform) => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)
  const reply = vi.fn().mockReturnValue(new Promise(() => {}))
  const { container } = renderMcp(reply, commandItem())
  const composer = document.createElement('textarea')
  composer.setAttribute('data-chat-composer-editor-row', '')
  container.append(composer)
  const send = vi.fn()
  composer.addEventListener('keydown', send)
  for (const repeat of [false, true, true]) {
    const event = new KeyboardEvent('keydown', { key: 'Enter', repeat,
      metaKey: platform === 'MacIntel', ctrlKey: platform === 'Win32',
      bubbles: true, cancelable: true })
    act(() => composer.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
  }
  expect(send).not.toHaveBeenCalled()
  expect(reply).toHaveBeenCalledTimes(1)
})

it('Enter on a focused Deny button does not approve the request', () => {
  const reply = vi.fn()
  const { button } = renderMcp(reply)
  button('Deny').focus()
  act(() => button('Deny').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(reply).not.toHaveBeenCalled()
})

it('keeps structured and empty arguments readable without hiding approval controls', () => {
  const item = mcpItem()
  item.permissionRequest!.details!.mcp!.arguments = { file_path: '/notes/meeting.md', options: { limit: 3, archived: false }, tags: ['project'] }
  const { container, button, render } = renderMcp(vi.fn(), item)
  expect(container.querySelector('dl')?.textContent).toContain('file_path/notes/meeting.md')
  expect(container.querySelector('dl')?.textContent).toContain('"archived": false')
  expect(button('Allow once').disabled).toBe(false)
  const empty = mcpItem('empty')
  empty.permissionRequest!.details!.mcp!.arguments = {}
  render(empty)
  expect(container.querySelector('dl')).toBeNull()
  expect(button('Deny').disabled).toBe(false)
})

it('MCP approval controls are disabled when the host has no permission reply transport', () => {
  const { button } = renderMcp()
  expect(button('Allow once').disabled).toBe(true)
  expect(button('Deny').disabled).toBe(true)
})

it('MCP reply delivery blocks duplicate clicks and surfaces a retryable failure', async () => {
  let finish!: (value: { ok: boolean; error?: string }) => void
  const reply = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve })).mockResolvedValue({ ok: true })
  const { container, button } = renderMcp(reply)
  act(() => { button('Allow once').click(); button('Allow once').click(); button('Deny').click() })
  expect(reply).toHaveBeenCalledTimes(1)
  await act(async () => finish({ ok: false, error: 'Worker disconnected. Try again.' }))
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Worker disconnected')
  expect(button('Allow once').disabled).toBe(false)
  await act(async () => button('Allow once').click())
  expect(reply).toHaveBeenCalledTimes(2)
})

it('rejected MCP reply promises permit retry and a different pending prompt resets submission state', async () => {
  const reply = vi.fn().mockRejectedValueOnce(new Error('Delivery failed')).mockResolvedValue({ ok: true })
  const { container, button, render } = renderMcp(reply)
  await act(async () => button('Allow once').click())
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Delivery failed')
  await act(async () => button('Allow once').click())
  render(mcpItem('second-permission'))
  expect(button('Allow once').disabled).toBe(false)
  expect(container.querySelector('[role="alert"]')).toBeNull()
  await act(async () => button('Deny').click())
  expect(reply).toHaveBeenLastCalledWith({ permissionId: 'second-permission', requestId: 'request', decision: 'deny' })
})

it('MCP remember action displays only the provider-offered scope and uses its permission decision', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const item = mcpItem()
  item.permissionRequest!.decisions.push({ id: 'allow_always', label: 'Allow for this session' })
  const { button, container } = renderMcp(reply, item)
  expect(container.textContent).not.toContain('Always allow')
  await act(async () => button('Allow for this session').click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'mcp-permission', requestId: 'request', decision: 'allow_always' })
})

it('guarded approval starts on No, ignores the global Enter shortcut, and accepts an explicit choice', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const item: ToolItem = {
    kind: 'tool', key: 'guarded', runId: 'run', callId: 'call', label: 'Permission', toolName: 'Bash', status: 'pending',
    permissionRequest: {
      permissionId: 'permission', requestId: 'request', provider: 'claude-code', summary: 'Approve this action?',
      defaultToNo: true, decisions: [{ id: 'allow_once', label: 'Allow once' }, { id: 'deny', label: 'Deny' }],
    },
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<ToolHostProvider value={{ onPermissionReply: reply }}><PermissionApprovalCard item={item} /></ToolHostProvider>))
    expect(container.textContent).toContain('Add note')
    expect(container.textContent).toContain('Allow once')
    expect(container.textContent).not.toContain('Submit')
    expect(container.textContent).not.toContain("don't ask again")
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(reply).not.toHaveBeenCalled()
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })))
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(reply).not.toHaveBeenCalled()
    const allow = container.querySelector<HTMLButtonElement>('button[aria-label="Allow once"]')!
    await act(async () => allow.click())
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ decision: 'allow_once', permissionId: 'permission' }))
  } finally { act(() => root.unmount()); container.remove() }
})


it.each([
  ['allow', 'mcp__fixture__search_notes'],
  ['deny', 'mcp__fixture__search_notes'],
  ['allow', 'CodexMcpTool'],
])('legacy MCP %s for %s uses the shared card and call transport', async (choice, toolName) => {
  const approveTool = vi.fn()
  const skipTool = vi.fn()
  const setApprovalMode = vi.fn()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  cleanups.push(() => { act(() => root.unmount()); container.remove() })
  const item: ToolItem = {
    kind: 'tool', key: 'legacy-call', runId: 'run', callId: 'legacy-call', label: 'Search notes',
    toolName, status: 'pending',
  }
  act(() => root.render(<ToolHostProvider value={{ approvalMode: 'ask_first', approveTool, skipTool, setApprovalMode }}>
    <McpTool item={item} payload={{ args: { ...(toolName === 'CodexMcpTool' ? { server: 'fixture', name: 'search_notes' } : {}), query: 'meeting notes' } }} />
  </ToolHostProvider>))
  expect(container.querySelector('[data-permission-approval-card]')).not.toBeNull()
  expect(container.textContent).toContain('Allow the fixture MCP server to run tool "search_notes"?')
  expect(container.querySelector('dd')?.textContent).toBe('meeting notes')
  expect(container.textContent).not.toContain('Run MCP Tool')
  expect(container.textContent).not.toContain('Always allow all tools')
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${choice === 'allow' ? 'Allow once' : 'Deny'}"]`)!
  await act(async () => { button.click(); button.click() })
  expect(choice === 'allow' ? approveTool : skipTool).toHaveBeenCalledExactlyOnceWith('legacy-call', 'run')
  expect(choice === 'allow' ? skipTool : approveTool).not.toHaveBeenCalled()
  expect(setApprovalMode).not.toHaveBeenCalled()
})

it('Claude MCP requests use the server card and plain Deny without requiring guidance', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const item = mcpItem()
  item.permissionRequest!.provider = 'claude-code'
  const { container, button } = renderMcp(reply, item)
  expect(container.querySelector('[data-provider="claude-code"]')).not.toBeNull()
  expect(container.textContent).not.toContain('Add note')
  await act(async () => button('Deny').click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'mcp-permission', requestId: 'request', decision: 'deny' })
})


function commandItem(provider: 'codex' | 'claude-code' | 'opencode' = 'codex', id = 'command-permission'): ToolItem {
  return {
    kind: 'tool', key: id, runId: 'run', callId: 'command-call', label: 'Command', toolName: 'Bash', status: 'pending',
    permissionRequest: {
      permissionId: id, requestId: 'request', provider, summary: 'Run npm install',
      details: { command: 'npm install', cwd: '/workspace/project', reason: 'Install project dependencies' },
      decisions: [{ id: 'allow_once', label: 'Allow once' }, { id: 'deny', label: 'Deny' }],
    },
  }
}

it.each(['codex', 'claude-code', 'opencode'] as const)('%s command approvals use the shared card and promote reason into the header', async (provider) => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container, button } = renderMcp(reply, commandItem(provider))
  const header = container.querySelector('[data-permission-approval-card] p')?.textContent
  expect(header).toBe('Install project dependencies')
  const values = [...container.querySelectorAll('dd')].map((element) => element.textContent)
  expect(values).toEqual(['npm install', '/workspace/project'])
  expect(container.textContent).not.toContain('Submit')
  expect(container.textContent).not.toContain('Skip')
  expect(container.querySelector('[data-permission-approval-card]')?.className).toContain('rounded-[22px]')
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(reply).not.toHaveBeenCalled()
  await act(async () => button('Allow once').click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'command-permission', requestId: 'request', decision: 'allow_once' })
})

it('command approval only displays a remember decision when offered and retains its scope', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const item = commandItem()
  item.permissionRequest!.decisions.push({ id: 'allow_always', label: 'Allow for this session', description: 'Applies only to this session' })
  const { button, container } = renderMcp(reply, item)
  expect(button('Allow for this session').title).toBe('Applies only to this session')
  expect(container.textContent).not.toContain('Always allow')
  await act(async () => button('Allow for this session').click())
  expect(reply).toHaveBeenCalledExactlyOnceWith({ permissionId: 'command-permission', requestId: 'request', decision: 'allow_always' })
})

it('file approvals preserve every path as visible rows in the shared card', () => {
  const item = commandItem()
  item.permissionRequest!.summary = 'Allow file changes'
  item.permissionRequest!.details = { files: ['/project/one.ts', '/project/two.ts'], cwd: '/project' }
  const { container } = renderMcp(vi.fn(), item)
  expect([...container.querySelectorAll('dt')].map((element) => element.textContent)).toEqual(['cwd', 'files'])
  expect(container.textContent).toContain('/project/one.ts')
  expect(container.textContent).toContain('/project/two.ts')
})

it('Claude can deny directly or add a note without Enter in that note approving anything', async () => {
  const reply = vi.fn().mockResolvedValue({ ok: true })
  const { container, button, render } = renderMcp(reply, commandItem('claude-code'))
  await act(async () => button('Deny').click())
  expect(reply).toHaveBeenLastCalledWith({ permissionId: 'command-permission', requestId: 'request', decision: 'deny' })
  render(commandItem('claude-code', 'next-command'))
  await act(async () => button('Add note').click())
  const textarea = container.querySelector('textarea')!
  expect(document.activeElement).toBe(textarea)
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'Use pnpm instead')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(reply).toHaveBeenCalledTimes(1)
  await act(async () => button('Deny').click())
  expect(reply).toHaveBeenLastCalledWith({ permissionId: 'next-command', requestId: 'request', decision: 'deny', guidance: 'Use pnpm instead' })
  render(commandItem('claude-code', 'third-command'))
  expect(container.querySelector('textarea')).toBeNull()
  expect(button('Allow once').disabled).toBe(false)
})

it('command delivery failures permit retry while duplicate replies remain blocked', async () => {
  const reply = vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({ ok: true })
  const { container, button } = renderMcp(reply, commandItem())
  await act(async () => { button('Allow once').click(); button('Deny').click() })
  expect(reply).toHaveBeenCalledTimes(1)
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Connection lost')
  await act(async () => button('Deny').click())
  expect(reply).toHaveBeenLastCalledWith({ permissionId: 'command-permission', requestId: 'request', decision: 'deny' })
})

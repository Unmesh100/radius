import { app, BrowserWindow, ipcMain, screen } from 'electron'
import assert from 'node:assert/strict'
import { writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { ChatInspectorService } from '../../../src/main/lib/chat/chat-inspector-service'
import { InspectorAttachmentStore } from '../../../src/main/lib/chat/inspector-attachments'
import { openAgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite'
import { registerChatInspectorHandlers } from '../../../src/main/lib/chat/chat-inspector-ipc'
import { normalizeGitHubPullRequest } from '../../../src/main/lib/chat/inspector-git'
import { parsePullRequestUrl } from '../../../src/shared/chat/inspector'

async function main() {
const output = process.env.INSPECTOR_SMOKE_OUTPUT!
app.setPath('userData', path.join(output, 'profile'))
app.dock?.hide()
const deadline = setTimeout(() => { console.error('Inspector smoke timed out'); app.exit(1) }, 60_000)
await app.whenReady()
const display = screen.getAllDisplays().find(d => d.id === Number(process.env.CODEX_VIRTUAL_DISPLAY_ID))
assert.ok(display, 'Requires a leased virtual display')
assert.ok(Number(process.env.CODEX_VIRTUAL_DISPLAY_REFRESH_HZ) >= 100)
assert.equal(display.bounds.x, Number(process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_X))
assert.equal(display.bounds.width, Number(process.env.CODEX_VIRTUAL_DISPLAY_BOUNDS_WIDTH))
const identity = parsePullRequestUrl('https://github.com/example/project/pull/42')!
let failing = false
const db = openAgentChatDatabase({ dbPath: ':memory:' })
const store = new InspectorAttachmentStore(db)
store.add('inspector-smoke', { kind: 'file', key: '/fixture/report.md', target: '/fixture/report.md', label: 'Implementation notes.md', createdAt: Date.now() })
store.add('inspector-smoke', { kind: 'link', key: 'https://example.com/notes', target: 'https://example.com/notes', label: 'Example notes', createdAt: Date.now() })
const service = new ChatInspectorService({ store, revealFolder: async folder => { actions.push({ folder }) }, threadId: () => null, projectPath: () => '/fixture/worktree',
  readWorkspace: async () => ({ path: '/fixture/worktree', branch: 'codex/chat-inspector', repository: 'github.com/example/project', isWorktree: true, headSha: 'head', changedFiles: 8, additions: 214, deletions: 37 }),
  readChanges: async () => { actions.push('requested changed files'); return { changedFolders: [] } },
  readReviewStats: async (_path, _chat, review) => review.mode === 'branch' ? { changedFiles: 2, additions: 214, deletions: 37 } : null,
  discover: async () => [identity], readPullRequest: async pr => normalizeGitHubPullRequest(pr, {
    title: 'Add chat inspector and tab status', state: 'OPEN', isDraft: false, headRefName: 'codex/chat-inspector', baseRefName: 'nightly', headRefOid: 'head', baseRefOid: 'base',
    headRepository: { nameWithOwner: 'example/project' }, mergeable: 'MERGEABLE', mergeStateStatus: failing ? 'BLOCKED' : 'CLEAN', reviewDecision: 'APPROVED', additions: 214, deletions: 37, changedFiles: 8,
    commits: { nodes: [{ commit: { oid: 'head', statusCheckRollup: { contexts: { totalCount: 1, nodes: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: failing ? 'FAILURE' : 'SUCCESS' }] } } } }] },
  }),
})
registerChatInspectorHandlers(service)
const actions: unknown[] = []
ipcMain.handle('inspector-smoke:record', (_event, value) => { actions.push(value) })
const win = new BrowserWindow({ x: display.bounds.x + 40, y: display.bounds.y + 40, width: 1280, height: 860, show: false,
  webPreferences: { preload: path.join(process.env.INSPECTOR_SMOKE_FIXTURES!, 'smoke-preload.cjs'), contextIsolation: true, sandbox: true } })
win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) console.error(message) })
await win.loadFile(path.join(output, 'index.html'))
assert.equal(screen.getDisplayMatching(win.getBounds()).id, display.id)
win.showInactive()
async function waitFor(expression: string) {
  for (let i = 0; i < 100; i++) {
    if (await win.webContents.executeJavaScript(expression)) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${expression}`)
}
async function click(label: string) {
  const clicked = await win.webContents.executeJavaScript(`(() => {
    const button = document.querySelector('button[aria-label=${JSON.stringify(label)}]');
    if (!button) return false;
    button.click();
    return true;
  })()`)
  assert.ok(clicked, `Inspector button unavailable: ${label}`)
}
async function toggleSection(label: string) {
  await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.chat-inspector-section > summary')).find(s => s.textContent.includes(${JSON.stringify(label)})).click()`)
}
async function assertHoverStyle(selector: string, property: string, expected: string, descendant = '') {
  const debug = win.webContents.debugger
  debug.attach('1.3')
  try {
    await debug.sendCommand('DOM.enable')
    await debug.sendCommand('CSS.enable')
    const { root } = await debug.sendCommand('DOM.getDocument')
    const { nodeId } = await debug.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector })
    assert.ok(nodeId, `Missing hover target ${selector}`)
    await debug.sendCommand('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
    await waitFor(`getComputedStyle(document.querySelector(${JSON.stringify(selector + descendant)})).getPropertyValue(${JSON.stringify(property)}) === ${JSON.stringify(expected)}`)
  } finally {
    debug.detach()
  }
}
async function assertCollectionRowWidth(title: string, rowSelector: string) {
  const bounds = await win.webContents.executeJavaScript(`(() => {
    const collection = Array.from(document.querySelectorAll('details[data-collection]'))
      .find(section => section.querySelector('summary > span').textContent === ${JSON.stringify(title)});
    const heading = document.querySelector('.chat-inspector-heading').getBoundingClientRect();
    return Array.from(collection.querySelectorAll(${JSON.stringify(rowSelector)})).map(row => {
      const { left, right } = row.getBoundingClientRect();
      return left === heading.left && right === heading.right;
    });
  })()`)
  assert.deepEqual(bounds, [true, true], `${title} rows use the same width as the branch row`)
}
try {
  await waitFor('document.querySelector(".chat-inspector-toggle")?.getClientRects().length > 0')
  assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-inspector-toggle").getAttribute("aria-expanded")'), 'false',
    'The wide chat starts with a visible Summary toggle and a closed panel')
  await click('Chat details')
  await waitFor('document.body.innerText.includes("Existing pull request #42")')
  assert.equal(await win.webContents.executeJavaScript(`(() => {
    const row = document.querySelector('.chat-inspector-pr-suggestion');
    const icon = row.querySelector('.chat-inspector-pr-icon');
    const label = row.querySelector('.chat-inspector-attachment-link');
    const attach = row.querySelector('.chat-inspector-attach-pr');
    const iconBounds = icon.getBoundingClientRect();
    return iconBounds.width === icon.querySelector('svg').getBoundingClientRect().width
      && label.getBoundingClientRect().left - iconBounds.right === parseFloat(getComputedStyle(row).columnGap)
      && attach.getBoundingClientRect().left > label.getBoundingClientRect().right
      && getComputedStyle(icon).overflow === 'visible';
  })()`), true, 'The PR status icon stays compact next to the label and its dot remains visible')
  assert.equal((await service.request({ action: 'get', conversationId: 'inspector-smoke' })).pullRequests.length, 0)
  await assertHoverStyle('.chat-inspector-pr-suggestion', 'background-color', 'rgb(243, 242, 239)')
  await click('Attach PR #42')
  await waitFor('document.body.innerText.includes("Ready to merge")')
  assert.ok(await win.webContents.executeJavaScript('document.querySelector(".chat-inspector-body").getBoundingClientRect().height < 324'), 'Collapsed sections should fit in a compact card')
  assert.equal(await win.webContents.executeJavaScript('document.querySelectorAll(".chat-inspector details[open]").length'), 0)
  assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-inspector-toggle").getAttribute("aria-expanded")'), 'true')
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector-body")).transform === "matrix(1, 0, 0, 1, 0, 0)"')
  assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-inspector").innerText.includes("Updated")'), false)
  for (const width of [1144, 1280, 1600]) {
    win.setContentSize(width, 820)
    await waitFor(`window.innerWidth === ${width}`)
    const layout = await win.webContents.executeJavaScript(`(() => {
      const parent = document.querySelector('.codex-subagent-parent').getBoundingClientRect();
      const content = document.querySelector('.codex-subagent-parent-content').getBoundingClientRect();
      const panel = document.querySelector('.chat-inspector-body');
      const card = panel.getBoundingClientRect();
      const header = document.querySelector('.chat-inspector-header');
      const effect = getComputedStyle(header, '::before');
      const transcript = document.querySelector('.transcript-scroll');
      const composer = document.querySelector('.composer').getBoundingClientRect();
      return { width: parent.width, contentWidth: content.width, top: card.top-parent.top, right: parent.right-card.right,
        headerHeight: header.getBoundingClientRect().height, title: header.querySelector('.chat-inspector-title').textContent.trim(),
        blur: effect.backdropFilter, mask: effect.maskImage, transcriptPadding: parseFloat(getComputedStyle(transcript).paddingBlockStart),
        composerRight: composer.right, panelLeft: card.left, shadow: getComputedStyle(panel).boxShadow };
    })()`)
    assert.equal(layout.contentWidth, width, 'The scroller keeps the full pane width')
    assert.ok(layout.composerRight < layout.panelLeft, 'The panel stays clear of the composer')
    assert.equal(layout.top, layout.headerHeight, 'The inspector begins below the floating header')
    assert.equal(layout.transcriptPadding, layout.headerHeight + 12, 'The first message clears the header and its fade')
    assert.equal(layout.title, 'worktree / Wire the chat inspector')
    assert.match(layout.blur, /^blur\(/)
    assert.match(layout.mask, /^linear-gradient\(/)
    assert.equal(layout.right, 16)
    assert.notEqual(layout.shadow, 'none')
  }
  win.setContentSize(1280, 820)
  await waitFor('window.innerWidth === 1280')
  await mkdir(output, { recursive: true })
  await writeFile(path.join(output, 'wide.png'), (await win.webContents.capturePage()).toPNG())
  const cardBounds = await win.webContents.executeJavaScript('(() => { const r = document.querySelector(".chat-inspector-body").getBoundingClientRect(); return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } })()')
  assert.equal(cardBounds.width, 300)
  await writeFile(path.join(output, 'compact-card.png'), (await win.webContents.capturePage(cardBounds)).toPNG())
  await win.webContents.executeJavaScript(`document.body.style.cssText = '--theme-fg-primary:#ecebe8;--theme-fg-secondary:#bab7b0;--theme-fg-muted:#95918a;--theme-border-default:#3d3a36;--chat-surface-elevated:#242321;--theme-surface-hover:#33312e;background:#191817;color:#ecebe8'`)
  await writeFile(path.join(output, 'compact-card-dark.png'), (await win.webContents.capturePage(cardBounds)).toPNG())
  await win.webContents.executeJavaScript('document.body.style.cssText = ""')
  failing = true
  await win.webContents.executeJavaScript('window.dispatchEvent(new Event("fixture-refresh-inspector"))')
  await waitFor('document.body.innerText.includes("Checks failed")')
  assert.equal(await win.webContents.executeJavaScript(`(() => {
    const branch = document.querySelector('button.chat-inspector-heading');
    return branch.querySelector(':scope > span').textContent === 'codex/chat-inspector' && branch.title === '/fixture/worktree'
      && branch.querySelector('[data-diff=addition]')?.textContent === '+214'
      && branch.querySelector('[data-diff=deletion]')?.textContent === '−37'
      && !document.querySelector('.chat-inspector').innerText.includes('logo.svg');
  })()`), true, 'The branch action shows branch review line counts beside its name')
  const secondPullRequest = 'https://github.com/example/project/pull/43'
  await service.request({ action: 'attach', conversationId: 'inspector-smoke', kind: 'pull_request', target: secondPullRequest })
  await win.webContents.executeJavaScript('window.dispatchEvent(new Event("fixture-refresh-inspector"))')
  await waitFor('document.body.innerText.includes("Pull requests")')
  assert.deepEqual(await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('details[data-collection]')).map(section => [
    section.querySelector('summary > span').textContent,
    section.open,
    getComputedStyle(section, '::before').borderTopWidth,
  ])`), [['Pull requests', false, '1px'], ['Subagents', false, '1px'], ['Background tasks', false, '1px'], ['Attachments', false, '1px']])
  assert.equal(await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('details[data-collection] > summary')).every(summary => {
    const rowPadding = parseFloat(getComputedStyle(summary).getPropertyValue('--chat-inspector-row-padding-inline'));
    const title = summary.querySelector('span').getBoundingClientRect();
    const icon = summary.querySelector('svg');
    const chevron = getComputedStyle(icon);
    const gap = parseFloat(getComputedStyle(summary).columnGap);
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    return (reducedMotion ? chevron.transitionDuration === '0s' : chevron.transitionProperty === 'transform, opacity' && chevron.transitionDuration === '0.08s')
      && !summary.querySelector('.chat-inspector-count')
      && chevron.opacity === '0'
      && icon.getBoundingClientRect().left === title.right + gap
      && getComputedStyle(summary, '::before').content === 'none'
      && title.left === summary.parentElement.getBoundingClientRect().left + rowPadding / 2;
  })`), true, 'Collection titles have no counts and sit next to the hidden chevrons')
  const collectionSummary = 'details[data-collection] > summary'
  await waitFor(`getComputedStyle(document.querySelector('${collectionSummary} > span')).color === 'rgb(142, 139, 132)'`)
  await assertHoverStyle(collectionSummary, 'color', 'rgb(41, 40, 35)', ' > span:first-of-type')
  await assertHoverStyle(collectionSummary, 'opacity', '1', ' > svg:last-child')
  await toggleSection('Pull requests')
  await waitFor('document.body.innerText.includes("PR #42") && document.body.innerText.includes("PR #43")')
  await assertCollectionRowWidth('Pull requests', '.chat-inspector-pr-link')
  await toggleSection('Subagents')
  await waitFor('document.querySelector(".chat-inspector").innerText.includes("Atlas")')
  await waitFor(`(() => {
    const icons = [...document.querySelectorAll('img.chat-inspector-agent-favicon')];
    return icons.length === 2 && icons.every(icon => icon.complete && icon.naturalWidth > 0);
  })()`)
  assert.deepEqual(await win.webContents.executeJavaScript(`[...document.querySelectorAll('img.chat-inspector-agent-favicon')].map(icon => [
    /fill="(#[a-f0-9]+)"/.exec(decodeURIComponent(icon.src))?.[1],
    icon.closest('button').querySelector('small').textContent,
  ])`), [['#edaa61', 'running'], ['#64a2ff', 'completed']])
  await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Atlas')).click()`)
  assert.deepEqual(actions[0], { child: 'child-1' })
  await toggleSection('Subagents')
  assert.equal(await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('summary')).some(summary => /PR #4[23]/.test(summary.textContent))`), false)
  await click('Open PR #42 in split pane. Checks failed')
  assert.deepEqual(actions[1], { target: identity.url })
  await service.request({ action: 'detach', conversationId: 'inspector-smoke', kind: 'pull_request', key: parsePullRequestUrl(secondPullRequest)!.key })
  await win.webContents.executeJavaScript('window.dispatchEvent(new Event("fixture-refresh-inspector"))')
  await waitFor('!document.body.innerText.includes("Pull requests") && document.body.innerText.includes("PR #42")')
  await win.webContents.executeJavaScript('document.querySelector("button.chat-inspector-heading").click()')
  assert.deepEqual(actions[2], { diff: '/fixture/worktree', mode: 'branch' })
  await toggleSection('Attachments')
  await waitFor('document.querySelector(".chat-inspector").innerText.includes("Implementation notes.md")')
  await assertCollectionRowWidth('Attachments', '.chat-inspector-row')
  await assertHoverStyle('.chat-inspector-section-content .chat-inspector-row-with-actions', 'background-color', 'rgb(243, 242, 239)')
  assert.equal(await win.webContents.executeJavaScript('document.querySelectorAll(".chat-inspector-attachment-link").length'), 2, 'Do not repeat PRs in attachments')
  await click('Detach Implementation notes.md')
  await waitFor('!document.body.innerText.includes("Implementation notes.md")')
  await waitFor('document.body.innerText.includes("Example notes") && !document.body.innerText.includes("Attachments")')
  const loaded = await service.request({ action: 'get', conversationId: 'inspector-smoke' })
  assert.equal(loaded.attachments.some(a => a.kind === 'file'), false)
  assert.equal(await win.webContents.executeJavaScript(`document.querySelector(${JSON.stringify('input[aria-label="Draft message"]')}).value`), 'Keep my draft')
  await click('Chat details')
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "hidden"')
  win.setContentSize(900, 780)
  await waitFor("window.innerWidth === 900")
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "hidden"')
  assert.equal(await win.webContents.executeJavaScript(`(() => {
    const toggle = document.querySelector('.chat-inspector-toggle');
    return toggle.textContent.trim() === '' && !!toggle.querySelector('svg')
      && document.getElementById(toggle.getAttribute('aria-controls')).classList.contains('chat-inspector-body');
  })()`), true, 'Compact chats use one icon-only panel toggle')
  const headerAlignment = await win.webContents.executeJavaScript(`(() => {
    const headerTop = document.querySelector('.chat-inspector-header').getBoundingClientRect().top;
    const center = selector => {
      const { top, height } = document.querySelector(selector).getBoundingClientRect();
      return top + height / 2 - headerTop;
    };
    return [
      center('.chat-inspector-title img'),
      center('.chat-inspector-title span'),
      center('.chat-inspector-toggle svg'),
    ];
  })()`)
  assert.deepEqual(headerAlignment, [17, 17, 17], 'The folder, title, and toggle share the raised centerline')
  await click('Chat details')
  await waitFor('document.querySelector(".chat-inspector-toggle").getAttribute("aria-expanded") === "true"')
  for (const width of [900, 721, 720, 640, 480]) {
    win.setContentSize(width, 780)
    await waitFor(`window.innerWidth === ${width}`)
    assert.equal(await win.webContents.executeJavaScript(`(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const parent = bounds('.codex-subagent-parent');
      const scroller = bounds('.transcript-scroll');
      const chat = bounds('.transcript');
      const panel = bounds('.chat-inspector-body');
      const composer = bounds('.composer');
      const overlaysChat = chat.right > panel.left && composer.right > panel.left;
      return scroller.right === parent.right && overlaysChat;
    })()`), true, `The inspector uses the expected layout and keeps the scrollbar at the pane edge at ${width}px`)
  }
  await win.webContents.executeJavaScript(`document.querySelector('.composer input').dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true }))`)
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "hidden"')
  win.setContentSize(900, 780)
  await waitFor("window.innerWidth === 900")
  await click('Chat details')
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "visible"')
  await writeFile(path.join(output, 'narrow.png'), (await win.webContents.capturePage()).toPNG())
  await toggleSection('Plan')
  await waitFor('document.querySelector(".chat-inspector").innerText.includes("Verify inspector behavior")')
  await win.webContents.executeJavaScript('window.dispatchEvent(new Event("fixture-refresh-inspector"))')
  assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-inspector").innerText.includes("Verify inspector behavior")'), true, 'Refresh preserves disclosure state')
  await win.webContents.executeJavaScript(`document.querySelector('.chat-inspector-toggle').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "hidden"')
  assert.equal(await win.webContents.executeJavaScript('parseFloat(getComputedStyle(document.querySelector(".transcript-scroll")).paddingInlineEnd)'), 16,
    'Closing the inspector restores the transcript inset')
  await waitFor('document.activeElement.className === "chat-inspector-toggle"')
  await click('Chat details')
  await waitFor('document.querySelector(".chat-inspector-toggle").getAttribute("aria-expanded") === "true"')
  await click('Chat details')
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "hidden"')
  await win.loadFile(path.join(output, 'index.html'), { query: { splitPane: '1' } })
  await waitFor('!!document.querySelector(".chat-inspector")')
  win.setContentSize(1280, 820)
  await waitFor('window.innerWidth === 1280')
  assert.equal(await win.webContents.executeJavaScript('!!document.querySelector(".chat-inspector-header")'), false,
    'The native split pane owns the title and toggle')
  const toggleNative = () => win.webContents.executeJavaScript('window.dispatchEvent(new Event("fixture-native-inspector-toggle"))')
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "hidden"')
  const motion = await win.webContents.executeJavaScript(`(async () => {
    const toggle = () => window.dispatchEvent(new Event('fixture-native-inspector-toggle'));
    const scroller = document.querySelector('.transcript-scroll');
    const composer = document.querySelector('.composer-frame');
    const panel = document.querySelector('.chat-inspector-body');
    const transcript = scroller.firstElementChild;
    const input = composer.firstElementChild;
    // Add enough wrapping text to expose a reflow and scroll jump.
    for (let index = 0; index < 60; index++) {
      const paragraph = document.createElement('p');
      paragraph.textContent = 'The Summary toggle should preserve this line wrapping. '.repeat(5);
      transcript.append(paragraph);
    }
    scroller.scrollTop = 500;
    const readLayout = () => [
      transcript.offsetWidth, input.offsetWidth, transcript.offsetHeight,
      scroller.scrollTop, scroller.scrollHeight, scroller.getBoundingClientRect().right,
    ];
    const before = readLayout();
    toggle();
    for (let frame = 0; panel.parentElement.dataset.expanded !== 'true' && frame < 12; frame++) {
      await new Promise(requestAnimationFrame);
    }
    if (panel.parentElement.dataset.expanded !== 'true') throw new Error('Summary did not open');
    const start = readLayout();
    const content = [transcript, input].flatMap(element => element.getAnimations());
    const transitions = [...content, ...panel.getAnimations()];
    const translateOnly = content.every(animation => animation.effect.getKeyframes().every(frame => frame.translate !== undefined));
    const durations = transitions.map(transition => transition.effect.getTiming().duration);
    for (const transition of transitions) {
      transition.pause();
      transition.currentTime = transition.effect.getTiming().duration / 2;
    }
    const midway = readLayout();
    const offsets = [transcript, input].map(node => parseFloat(getComputedStyle(node).translate));
    const opacity = parseFloat(getComputedStyle(panel).opacity);
    transitions.forEach(transition => transition.finish());
    const panelLeft = panel.getBoundingClientRect().left;
    const clearsPanel = [transcript, input].every(node => node.getBoundingClientRect().right < panelLeft);
    return { before, start, midway, after: readLayout(), offsets, opacity, durations, translateOnly, clearsPanel,
      reduced: matchMedia('(prefers-reduced-motion: reduce)').matches };
  })()`)
  assert.deepEqual(motion.start, motion.before, 'Opening preserves width, line wrapping, scroll position, and scrollbar placement')
  assert.deepEqual(motion.midway, motion.before)
  assert.deepEqual(motion.after, motion.before)
  assert.equal(motion.clearsPanel, true, 'The wide pane fits the chat beside Summary')
  if (motion.reduced) {
    assert.deepEqual(motion.durations, [])
  } else {
    assert.deepEqual(motion.durations, [120, 120, 120, 120])
    assert.ok(motion.translateOnly, 'The transcript and composer animate only their horizontal position')
    assert.equal(motion.offsets[0], motion.offsets[1], 'Transcript and composer share the same motion')
    assert.ok(motion.offsets[0] < 0 && motion.offsets[0] > -164)
    assert.ok(motion.opacity > 0 && motion.opacity < 1)

    const reversal = await win.webContents.executeJavaScript(`(async () => {
      const toggle = () => window.dispatchEvent(new Event('fixture-native-inspector-toggle'));
      const input = document.querySelector('.composer');
      const panel = document.querySelector('.chat-inspector-body');
      const center = () => {
        const { left, width } = input.getBoundingClientRect();
        return left + width / 2;
      };
      toggle();
      for (let frame = 0; panel.parentElement.dataset.expanded !== 'false' && frame < 12; frame++) {
        await new Promise(requestAnimationFrame);
      }
      const [closing] = input.getAnimations();
      if (!closing) throw new Error('Expected the composer to animate on close');
      for (const animation of [closing, ...panel.getAnimations()]) {
        animation.pause();
        animation.currentTime = 60;
      }
      const before = center();
      toggle();
      for (let frame = 0; panel.parentElement.dataset.expanded !== 'true' && frame < 12; frame++) {
        await new Promise(requestAnimationFrame);
      }
      const [opening] = input.getAnimations();
      if (!opening) throw new Error('Expected the composer to retarget on reopen');
      opening.pause();
      opening.currentTime = 0;
      const after = center();
      opening.finish();
      panel.getAnimations().forEach(animation => animation.finish());
      return { before, after };
    })()`)
    assert.ok(Math.abs(reversal.before - reversal.after) < 1, 'Reversing the slide keeps the composer at its current position')
  }
  await waitFor('document.querySelector(".chat-inspector").dataset.expanded === "true"')
  await toggleNative()
  await waitFor('getComputedStyle(document.querySelector(".chat-inspector")).visibility === "hidden"')
  await toggleNative()
  await waitFor('document.querySelector(".chat-inspector").dataset.expanded === "true"')
  assert.equal(await win.webContents.executeJavaScript('document.body.innerText.includes("Attach a resource")'), false)
  assert.ok(!actions.includes('requested changed files'))
  await click('Review branch codex/chat-inspector')
  assert.deepEqual(actions.at(-1), { diff: '/fixture/worktree', mode: 'branch' })
  assert.equal(await win.webContents.executeJavaScript('!!document.querySelector("[data-background-tasks-strip]")'), false)
  await toggleSection('Background tasks')
  await waitFor('document.querySelector(".chat-inspector").innerText.includes("Local preview")')
  await click('Stop Local preview')
  await waitFor('document.querySelector("[data-background-tasks-inline] [role=status]")?.textContent === "stopped"')
  assert.deepEqual(actions.at(-1), { stop: 'fixture-task' })
  store.add('inspector-smoke', { kind: 'worktree', key: output, target: output, label: 'Test worktree', createdAt: Date.now() })
  await win.webContents.executeJavaScript('window.dispatchEvent(new Event("fixture-refresh-inspector"))')
  await waitFor('document.body.innerText.includes("Attachments")')
  await toggleSection('Attachments')
  await waitFor('document.body.innerText.includes("Test worktree")')
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('.chat-inspector-attachment-link')].find(button => button.textContent === 'Test worktree').click()`)
  await waitFor(`document.querySelector('button[aria-label="Detach Test worktree"]:not(:disabled)') !== null`)
  assert.deepEqual(actions.at(-1), { folder: output })
  assert.equal(await win.webContents.executeJavaScript('document.querySelector(".chat-inspector").innerText.includes("/fixture/worktree")'), false)
  await writeFile(path.join(output, 'result.json'), JSON.stringify({ ok: true, checks: ['trusted IPC', 'compact collapsed card', 'details collapsed by default', 'no duplicate PR attachment', 'live PR change', 'subagent drilldown', 'PR open', 'durable detach', 'draft preservation', 'compact inspector slides in and overlays the chat at narrow widths', 'disclosure persistence', 'focus restoration'], cardBounds, actions, display }, null, 2))
  console.log('Inspector Electron smoke passed')
  clearTimeout(deadline); win.destroy(); service.close(); app.exit(0)
} catch (error) { console.error(error); clearTimeout(deadline); app.exit(1) }
}
void main().catch(error => { console.error(error); app.exit(1) })

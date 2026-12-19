// Each `prepareBrowser*Arguments` function normalizes a JSON-RPC input shape into the strict
// shape the matching tool expects. Pi passes raw JSON values from the model — these helpers
// are the runtime gate where unsupported fields are dropped and primitive coercions land.

export function sanitizeObjectInput(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function prepareBrowserRunArguments(input: unknown): Record<string, unknown> {
  const candidate = sanitizeObjectInput(input)
  const code =
    typeof candidate.code === 'string'
      ? candidate.code
      : typeof candidate.script === 'string'
        ? candidate.script
        : ''
  const prepared: Record<string, unknown> = { code }
  if (typeof candidate.title === 'string') {
    const title = candidate.title.trim().replace(/\s+/g, ' ').slice(0, 80)
    if (title) prepared.title = title
  }
  if (isFiniteNumber(candidate.timeoutMs)) prepared.timeoutMs = candidate.timeoutMs
  if (typeof candidate.groupTitle === 'string' && candidate.groupTitle.trim()) {
    prepared.groupTitle = candidate.groupTitle.trim()
  }
  return prepared
}

export function prepareBrowserNavigateArguments(input: unknown): Record<string, unknown> {
  const candidate = typeof input === 'string' ? { url: input } : sanitizeObjectInput(input)
  const prepared: Record<string, unknown> = {
    url: typeof candidate.url === 'string' ? candidate.url : '',
  }
  if (isFiniteNumber(candidate.timeoutMs)) prepared.timeoutMs = candidate.timeoutMs
  if (typeof candidate.groupTitle === 'string' && candidate.groupTitle.trim()) {
    prepared.groupTitle = candidate.groupTitle.trim()
  }
  return prepared
}

export function prepareFigmaCopySvgArguments(input: unknown): Record<string, unknown> {
  const candidate = typeof input === 'string' ? { nodeUrl: input } : sanitizeObjectInput(input)
  const prepared: Record<string, unknown> = {}
  const nodeUrl = typeof candidate.nodeUrl === 'string'
    ? candidate.nodeUrl
    : typeof candidate.url === 'string'
      ? candidate.url
      : ''
  if (nodeUrl.trim()) prepared.nodeUrl = nodeUrl.trim()
  if (typeof candidate.savePath === 'string' && candidate.savePath.trim()) prepared.savePath = candidate.savePath.trim()
  return prepared
}

export function prepareBrowserObserveArguments(input: unknown): Record<string, unknown> {
  const candidate = sanitizeObjectInput(input)
  const prepared: Record<string, unknown> = {}
  if (candidate.crop && typeof candidate.crop === 'object') {
    const crop = candidate.crop as Record<string, unknown>
    prepared.crop = {
      x: Number(crop.x),
      y: Number(crop.y),
      width: Number(crop.width),
      height: Number(crop.height),
    }
  }
  if (candidate.format === 'png' || candidate.format === 'jpeg') prepared.format = candidate.format
  if (isFiniteNumber(candidate.quality)) prepared.quality = candidate.quality
  if (isFiniteNumber(candidate.timeoutMs)) prepared.timeoutMs = candidate.timeoutMs
  if (candidate.screenshot === false) prepared.screenshot = false
  if (candidate.screenshot === true) prepared.screenshot = true
  if (candidate.visibleDom === true) prepared.visibleDom = true
  if (candidate.visibleDom === false) prepared.visibleDom = false
  if (typeof candidate.maxChars === 'number') prepared.maxChars = candidate.maxChars
  if (isFiniteNumber(candidate.quietMs)) prepared.quietMs = candidate.quietMs
  return prepared
}

export function prepareBrowserClaimTabArguments(input: unknown): Record<string, unknown> {
  const candidate = sanitizeObjectInput(input)
  const prepared: Record<string, unknown> = {}
  if (typeof candidate.tabId === 'string' || isFiniteNumber(candidate.tabId)) prepared.tabId = String(candidate.tabId)
  if (typeof candidate.browserTabId === 'string' || isFiniteNumber(candidate.browserTabId)) {
    prepared.browserTabId = String(candidate.browserTabId)
  }
  if (typeof candidate.targetId === 'string') prepared.targetId = candidate.targetId
  if (typeof candidate.url === 'string') prepared.url = candidate.url
  return prepared
}


export function prepareBrowserSaveSkillArguments(input: unknown): Record<string, unknown> {
  const candidate = sanitizeObjectInput(input)
  const prepared: Record<string, unknown> = {
    content: typeof candidate.content === 'string' ? candidate.content : '',
  }
  if (typeof candidate.kind === 'string') prepared.kind = candidate.kind
  if (typeof candidate.name === 'string') prepared.name = candidate.name
  if (typeof candidate.domain === 'string') prepared.domain = candidate.domain
  return prepared
}

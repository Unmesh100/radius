// Offline attribution. Sampled CPU, inclusive spans and wall-clock waits are
// deliberately separate: none is a count of every executed source line.
export function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const percentile = p => sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null
  return { count: sorted.length, totalMs: sorted.reduce((a, b) => a + b, 0),
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: sorted.at(-1) ?? null }
}

export function summarizeCPU(profile) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]))
  const parents = new Map()
  for (const node of profile.nodes) for (const child of node.children ?? []) parents.set(child, node.id)
  const rows = new Map()
  const leaves = new Map()
  let missingSamples = 0
  for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
    const node = nodes.get(profile.samples[i]), delta = profile.timeDeltas?.[i]
    if (!node || !Number.isFinite(delta) || delta < 0) { missingSamples++; continue }
    const f = node.callFrame
    const key = JSON.stringify([f.functionName, f.url, f.lineNumber, f.columnNumber])
    const row = rows.get(key) ?? { function: f.functionName || '(anonymous)', url: f.url,
      line: f.lineNumber >= 0 ? f.lineNumber + 1 : null, column: f.columnNumber >= 0 ? f.columnNumber + 1 : null,
      samples: 0, sampledSelfMs: 0 }
    row.samples++; row.sampledSelfMs += delta / 1000; rows.set(key, row)
    const leaf = leaves.get(node.id) ?? {samples: 0, sampledSelfMs: 0}
    leaf.samples++; leaf.sampledSelfMs += delta / 1000; leaves.set(node.id, leaf)
  }
  const stacks = [...leaves].map(([id, cost]) => {
    const frames = [], visited = new Set()
    while (nodes.has(id) && !visited.has(id)) {
      visited.add(id)
      const f = nodes.get(id).callFrame
      frames.push({function: f.functionName || '(anonymous)', url: f.url,
        line: f.lineNumber >= 0 ? f.lineNumber + 1 : null,
        column: f.columnNumber >= 0 ? f.columnNumber + 1 : null})
      id = parents.get(id)
    }
    return {...cost, frames: frames.reverse()}
  }).sort((a, b) => b.sampledSelfMs - a.sampledSelfMs)
  return { kind: 'sampled CPU; native bindings may share misleading V8 names', missingSamples,
    coordinates: 'V8 function entry locations, not timings for each executed line; bundled sources require matching source maps',
    functions: [...rows.values()].sort((a, b) => b.sampledSelfMs - a.sampledSelfMs), stacks }
}

export function summarizeNative(snapshot) {
  const pending = new Map(), stages = new Map(), commands = []
  let unmatchedAcknowledgements = 0
  for (const sample of snapshot.samples ?? []) {
    if (Number.isFinite(sample.durationNanoseconds)) {
      const values = stages.get(sample.stage) ?? []
      values.push(sample.durationNanoseconds / 1e6); stages.set(sample.stage, values)
    }
    if (sample.stage === 'commandEmission') pending.set(sample.commandId, sample)
    if (sample.stage === 'commandAcknowledgement') {
      const start = pending.get(sample.commandId)
      if (!start) { unmatchedAcknowledgements++; continue }
      pending.delete(sample.commandId)
      commands.push({ action: start.action, commandId: sample.commandId, result: sample.action,
        elapsedMs: (sample.timestampNanoseconds - start.timestampNanoseconds) / 1e6,
        sourceRevision: start.nativeRevision, sourceLayoutRevision: start.nativeLayoutRevision })
    }
  }
  return { kind: 'inclusive native spans and command ACK latency; not displayed frames',
    enabled: snapshot.enabled, overwrittenSamples: snapshot.overwrittenSamples,
    invalidClockSamples: snapshot.invalidClockSamples, unmatchedAcknowledgements,
    pendingCommands: [...pending.keys()], commands,
    splitAcknowledgement: distribution(commands.filter(x => x.action === 'split-menu-command').map(x => x.elapsedMs)),
    stages: Object.fromEntries([...stages].map(([key, values]) => [key, distribution(values)])) }
}

export function summarizeTrace(trace) {
  const open = new Map(), rows = new Map(), threads = new Map(), processes = new Map()
  let unmatchedEnds = 0
  const record = e => {
    if (!Number.isFinite(e.dur) || e.dur < 0) return
    const key = `${e.pid}:${e.tid}:${e.name}`
    const row = rows.get(key) ?? { pid: e.pid, tid: e.tid, name: e.name, durations: [] }
    row.durations.push(e.dur / 1000); rows.set(key, row)
  }
  for (const e of trace.traceEvents ?? []) {
    const key = `${e.pid}:${e.tid}`
    if (e.ph === 'M') {
      if (e.name === 'thread_name') threads.set(key, e.args?.name)
      if (e.name === 'process_name') processes.set(e.pid, e.args?.name)
    } else if (e.ph === 'X') record(e)
    else if (e.ph === 'B') { const stack = open.get(key) ?? []; stack.push(e); open.set(key, stack) }
    else if (e.ph === 'E') {
      const start = open.get(key)?.pop()
      if (start) record({ ...start, dur: e.ts - start.ts }); else unmatchedEnds++
    }
  }
  return { kind: 'inclusive trace spans; nested rows must not be summed', unmatchedEnds,
    unfinishedSpans: [...open.values()].reduce((n, stack) => n + stack.length, 0),
    events: [...rows.values()].map(({durations, ...row}) => ({ ...row,
      process: processes.get(row.pid), thread: threads.get(`${row.pid}:${row.tid}`), ...distribution(durations) }))
      .sort((a, b) => b.totalMs - a.totalMs) }
}

/** Inspect actual nested fork spans, not V8's shared native binding names. */
export function summarizePaneTransitionReads(trace) {
  const spans = (trace.traceEvents ?? []).filter(e => e.ph === 'X')
  const transitions = spans.filter(e => e.name === 'Radius.PaneTransition')
  const reads = spans.filter(e => e.name === 'Radius.NativeStateRead')
  const phases = {}
  let revisionOnlyReads = 0, fullSelectionReads = 0, missingReadSpans = 0
  for (const transition of transitions) {
    const phase = String(transition.args?.phase ?? 'unknown')
    phases[phase] = (phases[phase] ?? 0) + 1
    const nested = reads.filter(r => r.pid === transition.pid && r.tid === transition.tid
      && r.ts >= transition.ts && r.ts + r.dur <= transition.ts + transition.dur)
    // Auth failures and cancellation may correctly return before a state read.
    if (!nested.length) missingReadSpans++
    for (const read of nested) {
      if (read.args?.include_selection === false) revisionOnlyReads++
      if (read.args?.include_selection === true) fullSelectionReads++
    }
  }
  return { phases, revisionOnlyReads, fullSelectionReads, missingReadSpans }
}

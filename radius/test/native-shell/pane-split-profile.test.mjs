import test from 'node:test'
import assert from 'node:assert/strict'
import { distribution, summarizeCPU, summarizeNative, summarizeTrace, summarizePaneTransitionReads } from '../../scripts/lib/pane-split-profile.mjs'

test('nearest-rank distributions retain empty and tail evidence', () => {
  assert.deepEqual(distribution([]), {count:0,totalMs:0,p50Ms:null,p95Ms:null,maxMs:null})
  assert.equal(distribution([10, 1, NaN, 3, 2]).p50Ms, 2)
  assert.equal(distribution([10, 1, 3, 2]).p95Ms, 10)
})
test('CPU samples attribute only sampled self time and preserve source coordinates', () => {
  const p = summarizeCPU({nodes:[{id:1,callFrame:{functionName:'split',url:'split.ts',lineNumber:4,columnNumber:2}}],samples:[1,1,9],timeDeltas:[1000,2000,1000]})
  assert.equal(p.functions[0].sampledSelfMs, 3)
  assert.equal(p.functions[0].line, 5)
  assert.equal(p.missingSamples, 1)
  assert.equal(p.stacks[0].sampledSelfMs, 3)
  assert.equal(p.stacks[0].frames[0].function, 'split')
})
test('sampled stacks preserve distinct callers without attributing leaf cost to each parent', () => {
  const frame = functionName => ({functionName,url:'split.ts',lineNumber:0,columnNumber:0})
  const p = summarizeCPU({nodes:[
    {id:1,callFrame:frame('root'),children:[2,3]},
    {id:2,callFrame:frame('read'),children:[4]},
    {id:3,callFrame:frame('adopt'),children:[5]},
    {id:4,callFrame:frame('native')},{id:5,callFrame:frame('native')},
  ],samples:[4,5],timeDeltas:[3000,1000]})
  assert.equal(p.functions[0].sampledSelfMs, 4)
  assert.deepEqual(p.stacks.map(s => s.frames.map(f => f.function)), [
    ['root','read','native'], ['root','adopt','native'],
  ])
  assert.deepEqual(p.stacks.map(s => s.sampledSelfMs), [3,1])
})
test('native ACK correlation is by command identity rather than adjacency', () => {
  const p = summarizeNative({enabled:true,samples:[
    {stage:'commandEmission',commandId:'a',action:'split-menu-command',timestampNanoseconds:100},
    {stage:'layout',timestampNanoseconds:200,durationNanoseconds:1000000},
    {stage:'commandAcknowledgement',commandId:'unknown',timestampNanoseconds:300},
    {stage:'commandAcknowledgement',commandId:'a',action:'accepted',timestampNanoseconds:2000100},
  ]})
  assert.equal(p.splitAcknowledgement.p50Ms, 2)
  assert.equal(p.stages.layout.totalMs, 1)
  assert.equal(p.unmatchedAcknowledgements, 1)
  assert.equal(p.pendingCommands.length, 0)
})
test('nested trace rows remain inclusive and B/E stacks are per thread', () => {
  const p = summarizeTrace({traceEvents:[
    {ph:'B',pid:1,tid:1,name:'outer',ts:0}, {ph:'B',pid:1,tid:2,name:'parallel',ts:10},
    {ph:'B',pid:1,tid:1,name:'inner',ts:1000}, {ph:'E',pid:1,tid:1,ts:2000},
    {ph:'E',pid:1,tid:2,ts:3010}, {ph:'E',pid:1,tid:1,ts:4000},
  ]})
  assert.equal(p.events.find(x=>x.name==='outer').totalMs, 4)
  assert.equal(p.events.find(x=>x.name==='inner').totalMs, 1)
  assert.equal(p.events.find(x=>x.name==='parallel').totalMs, 3)
  assert.equal(p.unfinishedSpans, 0)
})

test('pane reads correlate by thread and containment, and expose selection-scan regressions', () => {
  const span = (name, ts, dur, args, tid = 1) => ({ph:'X', pid:1, tid, name, ts, dur, args})
  const p = summarizePaneTransitionReads({traceEvents:[
    span('Radius.PaneTransition', 100, 50, {phase:5}),
    span('Radius.NativeStateRead', 105, 2, {include_selection:false}),
    span('Radius.NativeStateRead', 105, 2, {include_selection:true}, 2),
    span('Radius.NativeStateRead', 80, 2, {include_selection:true}),
    span('Radius.PaneTransition', 200, 50, {phase:3}),
    span('Radius.NativeStateRead', 210, 2, {include_selection:true}),
    span('Radius.PaneTransition', 300, 1, {phase:2}),
  ]})
  assert.deepEqual(p, {phases:{5:1,3:1,2:1},revisionOnlyReads:1,fullSelectionReads:1,missingReadSpans:1})
})

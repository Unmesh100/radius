# Tab-switch projection and observation

Radius pins Electron fork `45.7.0-sandbox.2.0.62`, which provides
`BrowserWindow.getBrowserTabObservationToken()`.
There is no model-revision-only fallback: same-revision title, favicon, loading
and lifecycle changes still require native invalidation.

The window session remembers a token only after a successful read/clone. It
reuses its own deeply immutable order/group/layout values and drops retained
snapshots at disposal. The AppKit adapter owns an immutable copy of optional
renderer presentation, reuses unchanged rows and caches structural projections.
Closed rows and disposed-window caches are released. The adapter compares
values before the bridge write instead of allocating a second full JSON string.

Group-section projection builds membership once, preserves first-eligible
native-state precedence, and no longer scans all tabs for every group. Group
metadata is decoded once per projection; sort comparisons use indexed positions.
No cache predicts ownership, selection, order or mutation results.

## Reproduce the CPU-only adapter benchmark

From the repository root:

```sh
node radius/scripts/bench-tab-switch-projection.mjs \
  39caf54da7cb5c78642c66f1e44559d22289a05c /absolute/path/results.json
```

The benchmark bundles the actual baseline and candidate adapters, supplies
immutable native models, switches between two tabs with 10/50/200/500 tabs,
and simulates the required JSON bridge write. It measures 100 samples after
20 warmups, without a renderer, with retained renderer presentation, and with
a fresh renderer echo after each switch. All objects execute in one JavaScript
realm, as in production. The benchmark rejects duplicate bridge publications.
An earlier cross-realm exploratory harness inflated timings; do not use those
preliminary numbers. The committed samples use the corrected harness.
It excludes native command execution, the session read, AppKit rendering and
input-to-paint latency. It is not a whole-browser latency or RSS claim.

The committed `tab-switch-projection-results.json` records clean source
`7e9c3bd84178d59c50fbeead4453839089724380` against the baseline above.
At 500 tabs, p95 CPU time in milliseconds was:

| Adapter path | Baseline | Candidate |
| --- | ---: | ---: |
| Main-only | 2.35 | 0.51 |
| Retained renderer presentation | 2.20 | 0.53 |
| Fresh renderer echo per switch | 5.02 | 2.65 |

Every case published exactly 121 bridge writes (initial state plus 120
switches including warmup). At 10 tabs the renderer-echo path was effectively
unchanged, about 0.105 ms p95. Raw samples are included; these are single-run
microbenchmarks, not a claim that every operation improves by the same factor.

Focused regression coverage includes unchanged-token echoes, same-revision
metadata, unavailable tokens, clone failures, immutable background-row reuse,
theme/favicon invalidation, grouping ancestry, removals and disposal. The
500-tab fixture reuses exactly 498 rows on a selection-only change.

## Exact-binary integration qualification

The production Electron driver, window session and main AppKit adapter from
`7e9c3bd84178d59c50fbeead4453839089724380` passed together in a macOS ARM64
Tart guest limited to two CPUs and 4 GiB. The artifact-only Electron Preview
`candidate_GiiWzszOstK6rfw0hZWmw-ri` was compiled from
`6ba5704bc424e775d3c9d87f56f6014d41281d19`. Its archive SHA-256 is
`0bd0f3dc2e8dba4698440710aa5660fa6c321bc32489a3789b19089688259c40`.

With 50 lazy tabs, 20 selection commands preserved agreement between native,
session and projected active IDs. Fresh renderer echoes produced no additional
bridge writes; 20 identical native observer echoes produced zero model reads.
A subsequent mute metadata change was observed immediately. The result is in
`tab-switch-consumer-results.json`. This uses the actual session/adapter code
and a JSON bridge sink, not the Swift UI, so it does not establish paint timing.

The focused token/session/driver/adapter tests pass 95/95. The broader native
shell suite has 1,633 passes, one skip and one pre-existing failure in
`main-action-shortcut-routing.test.ts` (its synchronize fixture returns no
snapshot). That test and its production inputs are unchanged from the baseline.
The browser-runtime package typecheck passes. Broad Radius node typechecking
has the same 140 diagnostics as the baseline, with zero added diagnostics.

import * as React from 'react'
import {
  ChatRowOffsets,
  dropStaleChatVirtualMeasurements,
  syncChatRowMeasurement,
  type ChatVirtualMeasuredHeightSnapshot,
  type ChatVirtualMeasurementSnapshot,
  type ChatVirtualRow,
} from './chatTurnVirtualization'

type Measurements = Map<string, ChatVirtualMeasuredHeightSnapshot>

function rowHeight(row: ChatVirtualRow, measured: Measurements) {
  const value = measured.get(row.key)
  return value?.measurementIdentity === row.measurementIdentity ? value.height : row.estimatedHeight
}

export function useChatRowLayout(
  history: ChatVirtualRow[],
  tail: ChatVirtualRow | undefined,
  version: number,
  changed: React.RefObject<Measurements>,
  measured: React.RefObject<Measurements>,
  snapshots: React.RefObject<Map<string, ChatVirtualMeasurementSnapshot>>,
) {
  const tailKey = tail?.key
  const index = React.useMemo(() => {
    const keys = history.map(row => row.key)
    if (tailKey !== undefined) keys.push(tailKey)
    const positions = new Map<string, number>()
    keys.forEach((key, i) => positions.set(key, i))
    return { keys, positions }
  }, [history, tailKey])

  const committed = React.useRef<{ index: typeof index; offsets: ChatRowOffsets } | null>(null)
  const layout = React.useMemo(() => {
    void version
    const pending = new Map(changed.current)
    const last = committed.current
    if (!last || last.index !== index) {
      const heights = history.map(row => rowHeight(row, measured.current))
      if (tail) heights.push(rowHeight(tail, measured.current))
      return { index, pending, offsets: ChatRowOffsets.fromHeights(heights) }
    }

    const updates = new Map<number, number>()
    for (const [key, change] of pending) {
      const i = index.positions.get(key)
      if (i === undefined || i >= history.length) continue
      const row = history[i]
      if (change.measurementIdentity !== row.measurementIdentity) continue
      // The outer observer includes the model divider. A turn can also
      // settle before the outer observer has reported a size for this row.
      const outer = measured.current.get(key)
      updates.set(i, outer?.measurementIdentity === row.measurementIdentity
        ? outer.height : change.height + (row.dividerHeight ?? 0))
    }
    if (tail) updates.set(history.length, rowHeight(tail, measured.current))
    return { index, pending, offsets: last.offsets.withHeights(updates) }
  }, [index, tail, history, changed, measured, version])

  React.useLayoutEffect(() => {
    if (committed.current?.index !== index) {
      dropStaleChatVirtualMeasurements(tail ? [...history, tail] : history, snapshots.current, measured.current)
    } else if (tail) {
      syncChatRowMeasurement(tail, snapshots.current, measured.current)
    }
    // A child layout effect can report a newer measurement during this commit.
    for (const [key, value] of layout.pending) {
      if (changed.current.get(key) === value) changed.current.delete(key)
    }
    committed.current = layout
  }, [layout, index, tail, history, changed, measured, snapshots])

  return { keys: index.keys, offsets: layout.offsets }
}

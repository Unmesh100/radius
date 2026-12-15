import AppKit
import Dispatch
import Foundation

/// Window-scoped, opt-in native timing. Recording performs no I/O, JSON encoding,
/// timer scheduling, or full-workspace copying. Export only outside a measured
/// interaction. A completed layout or command acknowledgement is NOT a displayed
/// frame; only the external compositor/capture observer can establish that.
@MainActor
final class RadiusNativePerformanceTrace {
  enum Stage: String, Codable, Sendable {
    case input
    case commandEmission
    case commandAcknowledgement
    case stateUpdate
    case layout
    case sceneProjection
    case rowReconciliation
    case rowAccessibility
    case tabReveal
    case dragUpdate
    case splitResize
    case splitHeaders
    case sidebarFooter
    case paneResizeAcquire
    case paneResizePrepare
    case paneResizeRelease
    // Wall-clock fence lifetime, NOT CPU time and not proof of display.
    case paneResizeWait
    case paneDragPrepare
    case paneDragThumbnail
    case paneDragReady
    case paneDragFrame
    case paneDragCommit
    case paneDragDestination
    case paneDragHaptic
    case paneDragMiniatureVisibility
    case paneDragReturnReadiness
    case paneDragHandoffTimeout
    case spaceDismiss
    case spacePrepare
    case spaceVisibility
  }

  /// A synchronous decision/request, never proof of a displayed frame, scroll
  /// completion or focus. Geometry is in the tab document's coordinates. The
  /// AppKit return value is preserved verbatim, not interpreted as acceptance.
  struct TabReveal: Codable, Sendable {
    enum Decision: String, Codable, Sendable {
      case unchangedPrimary
      case noPrimary
      case noNormalRow
      case minimumRevealRequested
    }

    struct Request: Codable, Sendable {
      let rowFrame: CGRect
      let requestedRect: CGRect
      let visibleRectBefore: CGRect
      let visibleRectAfter: CGRect
      let scrollToVisibleReturned: Bool
      // AppKit can synchronously notify observers during the request. Keep
      // those post-call observations distinct from the request's source state.
      let activeTabIdAfterRequest: Int?
      let lastRevealedTabIdAfterRequest: Int?
      let nativeRevisionAfterRequest: Int
      let nativeLayoutRevisionAfterRequest: Int
    }

    let decision: Decision
    let activeTabId: Int?
    let previousRevealedTabId: Int?
    // Row animation eligibility does not imply an animated scroll request.
    let rowReconciliationAnimated: Bool
    let request: Request?
  }

  struct Sample: Codable, Sendable {
    let sequence: UInt64
    let stage: Stage
    let timestampNanoseconds: UInt64
    let durationNanoseconds: UInt64?
    let commandId: String?
    let action: String?
    let nativeRevision: Int?
    let nativeLayoutRevision: Int?
    let sourceEventTimestampSeconds: Double?
    let tabReveal: TabReveal?
  }

  struct Snapshot: Codable, Sendable {
    let schemaVersion: Int
    let enabled: Bool
    let clockDomain: String
    let sourceEventClockDomain: String
    let containsVisibleFrameEvidence: Bool
    let capacity: Int
    let overwrittenSamples: UInt64
    let invalidClockSamples: UInt64
    let samples: [Sample]
  }

  private let clock: () -> UInt64
  private let capacity: Int
  private(set) var enabled: Bool
  private var storage: [Sample?]
  private var nextIndex = 0
  private var count = 0
  private var sequence: UInt64 = 0
  private var overwrittenSamples: UInt64 = 0
  private var invalidClockSamples: UInt64 = 0

  init(
    enabled: Bool = ProcessInfo.processInfo.environment["RADIUS_NATIVE_PERFORMANCE_TRACE"] == "1",
    capacity: Int = 16_384,
    clock: @escaping () -> UInt64 = { DispatchTime.now().uptimeNanoseconds }
  ) {
    self.enabled = enabled
    self.capacity = min(65_536, max(1, capacity))
    self.clock = clock
    storage = enabled ? Array(repeating: nil, count: self.capacity) : []
  }

  func beginSpan() -> UInt64? {
    enabled ? clock() : nil
  }

  func finishSpan(_ stage: Stage, startedAt: UInt64?, nativeRevision: Int?, nativeLayoutRevision: Int? = nil) {
    guard enabled, let startedAt else { return }
    let finishedAt = clock()
    // A reversed injected/invalid clock is not a zero-cost successful sample.
    guard finishedAt >= startedAt else {
      invalidClockSamples &+= 1
      return
    }
    append(
      stage: stage, timestamp: startedAt,
      duration: finishedAt - startedAt, nativeRevision: nativeRevision,
      nativeLayoutRevision: nativeLayoutRevision
    )
  }

  func recordInput(_ event: NSEvent) {
    guard enabled else { return }
    append(
      stage: .input, timestamp: clock(), action: String(event.type.rawValue),
      sourceEventTimestamp: event.timestamp
    )
  }

  func recordCommand(
    _ stage: Stage,
    commandId: String,
    action: String,
    nativeRevision: Int?,
    nativeLayoutRevision: Int?
  ) {
    guard enabled else { return }
    append(
      stage: stage, timestamp: clock(), commandId: commandId, action: action,
      nativeRevision: nativeRevision, nativeLayoutRevision: nativeLayoutRevision
    )
  }

  func recordTabReveal(
    startedAt: UInt64? = nil,
    nativeRevision: Int,
    nativeLayoutRevision: Int,
    details: @autoclosure () -> TabReveal
  ) {
    // In particular, don't read view geometry or allocate a payload when off.
    guard enabled else { return }
    let finishedAt = clock()
    if let startedAt, finishedAt < startedAt {
      invalidClockSamples &+= 1
      return
    }
    append(
      stage: .tabReveal, timestamp: startedAt ?? finishedAt,
      duration: startedAt.map { finishedAt - $0 },
      nativeRevision: nativeRevision, nativeLayoutRevision: nativeLayoutRevision,
      tabReveal: details()
    )
  }

  private func append(
    stage: Stage,
    timestamp: UInt64,
    duration: UInt64? = nil,
    commandId: String? = nil,
    action: String? = nil,
    nativeRevision: Int? = nil,
    nativeLayoutRevision: Int? = nil,
    sourceEventTimestamp: Double? = nil,
    tabReveal: TabReveal? = nil
  ) {
    sequence &+= 1
    let sample = Sample(
      sequence: sequence, stage: stage, timestampNanoseconds: timestamp,
      durationNanoseconds: duration, commandId: commandId, action: action,
      nativeRevision: nativeRevision, nativeLayoutRevision: nativeLayoutRevision,
      sourceEventTimestampSeconds: sourceEventTimestamp, tabReveal: tabReveal
    )
    storage[nextIndex] = sample
    nextIndex = (nextIndex + 1) % capacity
    if count < capacity { count += 1 } else { overwrittenSamples &+= 1 }
  }

  func snapshot() -> Snapshot {
    let start = count == capacity ? nextIndex : 0
    let samples = (0..<count).compactMap { storage[(start + $0) % capacity] }
    return Snapshot(
      schemaVersion: 1, enabled: enabled,
      clockDomain: "DispatchTime.uptimeNanoseconds",
      sourceEventClockDomain: "NSEvent.timestamp; correlate explicitly before subtracting clocks",
      containsVisibleFrameEvidence: false,
      capacity: capacity, overwrittenSamples: overwrittenSamples,
      invalidClockSamples: invalidClockSamples, samples: samples
    )
  }
}

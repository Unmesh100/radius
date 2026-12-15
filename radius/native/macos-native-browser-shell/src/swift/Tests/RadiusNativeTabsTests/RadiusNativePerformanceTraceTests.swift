import XCTest
@testable import RadiusNativeTabs

final class RadiusNativePerformanceTraceTests: XCTestCase {
  func testPaneWaitRetainsLayoutFenceWithoutInventingModelRevisionOrDisplayProof() async {
    await MainActor.run {
      var now: UInt64 = 10
      let trace = RadiusNativePerformanceTrace(enabled: true, clock: { now })
      let start = trace.beginSpan()
      now = 90
      trace.finishSpan(.paneResizeWait, startedAt: start, nativeRevision: nil, nativeLayoutRevision: 42)
      let sample = trace.snapshot().samples.first
      XCTAssertEqual(sample?.durationNanoseconds, 80)
      XCTAssertEqual(sample?.nativeLayoutRevision, 42)
      XCTAssertNil(sample?.nativeRevision)
      XCTAssertFalse(trace.snapshot().containsVisibleFrameEvidence)
    }
  }

  func testDisabledTraceDoesNotReadClockOrAllocateSamples() async {
    await MainActor.run {
      var reads = 0
      let trace = RadiusNativePerformanceTrace(enabled: false, clock: { reads += 1; return 1 })
      XCTAssertNil(trace.beginSpan())
      trace.finishSpan(.layout, startedAt: 0, nativeRevision: 1)
      trace.recordCommand(.commandEmission, commandId: "a", action: "activate-tab", nativeRevision: 1, nativeLayoutRevision: 2)
      func unexpectedPayload() -> RadiusNativePerformanceTrace.TabReveal {
        XCTFail("Disabled tracing evaluated its payload")
        return .init(decision: .noPrimary, activeTabId: nil, previousRevealedTabId: nil,
                     rowReconciliationAnimated: false, request: nil)
      }
      trace.recordTabReveal(nativeRevision: 1, nativeLayoutRevision: 2, details: unexpectedPayload())
      XCTAssertEqual(reads, 0)
      XCTAssertTrue(trace.snapshot().samples.isEmpty)
      XCTAssertFalse(trace.snapshot().containsVisibleFrameEvidence)
    }
  }

  func testNestedSpansRecordActualDurationsWithoutConflatingDisplayTime() async {
    await MainActor.run {
      var now: UInt64 = 10
      let trace = RadiusNativePerformanceTrace(enabled: true, clock: { now })
      let outer = trace.beginSpan()
      now = 20
      let inner = trace.beginSpan()
      now = 40
      trace.finishSpan(.layout, startedAt: inner, nativeRevision: 7)
      now = 60
      trace.finishSpan(.stateUpdate, startedAt: outer, nativeRevision: 7)
      XCTAssertEqual(trace.snapshot().samples.map(\.durationNanoseconds), [20, 50])
      XCTAssertEqual(trace.snapshot().samples.map(\.timestampNanoseconds), [20, 10])
      XCTAssertFalse(trace.snapshot().containsVisibleFrameEvidence)
    }
  }

  func testBoundedBufferPreservesOrderAndReportsOverwrittenEvidence() async {
    await MainActor.run {
      let trace = RadiusNativePerformanceTrace(enabled: true, capacity: 2, clock: { 100 })
      for index in 1...5 {
        trace.recordCommand(.commandEmission, commandId: String(index), action: "close-tab", nativeRevision: index, nativeLayoutRevision: index)
      }
      let snapshot = trace.snapshot()
      XCTAssertEqual(snapshot.samples.map(\.sequence), [4, 5])
      XCTAssertEqual(snapshot.samples.map(\.commandId), ["4", "5"])
      XCTAssertEqual(snapshot.overwrittenSamples, 3)
    }
  }

  func testReversedClockIsNotReportedAsZeroCostWork() async {
    await MainActor.run {
      let trace = RadiusNativePerformanceTrace(enabled: true, clock: { 1 })
      trace.finishSpan(.layout, startedAt: 2, nativeRevision: 1)
      XCTAssertTrue(trace.snapshot().samples.isEmpty)
      XCTAssertEqual(trace.snapshot().invalidClockSamples, 1)
    }
  }

  func testIndependentWindowsDoNotShareCommandEvidence() async {
    await MainActor.run {
      let first = RadiusNativePerformanceTrace(enabled: true)
      let second = RadiusNativePerformanceTrace(enabled: true)
      first.recordCommand(.commandAcknowledgement, commandId: "a", action: "rejected", nativeRevision: nil, nativeLayoutRevision: nil)
      XCTAssertEqual(first.snapshot().samples.first?.action, "rejected")
      XCTAssertTrue(second.snapshot().samples.isEmpty)
    }
  }

  func testRevealRecordsRequestGeometryAndReturnWithoutClaimingCompletion() async throws {
    try await MainActor.run {
      var now: UInt64 = 40
      let trace = RadiusNativePerformanceTrace(enabled: true, clock: { now })
      let start = trace.beginSpan()
      now = 70
      let frame = CGRect(x: 10, y: 1000, width: 300, height: 34)
      let before = CGRect(x: 0, y: 0, width: 320, height: 400)
      for returned in [false, true] {
        trace.recordTabReveal(startedAt: start, nativeRevision: 11, nativeLayoutRevision: 17,
          details: .init(decision: .minimumRevealRequested, activeTabId: 9, previousRevealedTabId: 3,
            rowReconciliationAnimated: true,
            request: .init(rowFrame: frame, requestedRect: frame.insetBy(dx: 0, dy: -4),
              visibleRectBefore: before, visibleRectAfter: before,
              scrollToVisibleReturned: returned, activeTabIdAfterRequest: 12,
              lastRevealedTabIdAfterRequest: 12, nativeRevisionAfterRequest: 13,
              nativeLayoutRevisionAfterRequest: 19)))
      }
      let snapshot = try JSONDecoder().decode(RadiusNativePerformanceTrace.Snapshot.self,
                                              from: JSONEncoder().encode(trace.snapshot()))
      XCTAssertEqual(snapshot.samples.map(\.stage), [.tabReveal, .tabReveal])
      XCTAssertEqual(snapshot.samples.map(\.timestampNanoseconds), [40, 40])
      XCTAssertEqual(snapshot.samples.map(\.durationNanoseconds), [30, 30])
      XCTAssertEqual(snapshot.samples.map(\.nativeRevision), [11, 11])
      XCTAssertEqual(snapshot.samples.map(\.nativeLayoutRevision), [17, 17])
      let details = try XCTUnwrap(snapshot.samples.first?.tabReveal)
      XCTAssertEqual(details.activeTabId, 9)
      XCTAssertEqual(details.previousRevealedTabId, 3)
      XCTAssertTrue(details.rowReconciliationAnimated)
      XCTAssertEqual(details.decision, .minimumRevealRequested)
      XCTAssertEqual(details.request?.rowFrame, frame)
      XCTAssertEqual(details.request?.requestedRect, CGRect(x: 10, y: 996, width: 300, height: 42))
      XCTAssertEqual(details.request?.visibleRectBefore, before)
      XCTAssertEqual(details.request?.visibleRectAfter, before)
      XCTAssertEqual(details.request?.activeTabIdAfterRequest, 12)
      XCTAssertEqual(details.request?.lastRevealedTabIdAfterRequest, 12)
      XCTAssertEqual(details.request?.nativeRevisionAfterRequest, 13)
      XCTAssertEqual(details.request?.nativeLayoutRevisionAfterRequest, 19)
      XCTAssertEqual(snapshot.samples.map { $0.tabReveal?.request?.scrollToVisibleReturned }, [false, true])
      XCTAssertTrue(snapshot.samples.allSatisfy { $0.commandId == nil })
      XCTAssertFalse(snapshot.containsVisibleFrameEvidence)
    }
  }

  func testRevealSkipsRemainDistinctBoundedAndHaveNoRequestDuration() async {
    await MainActor.run {
      let trace = RadiusNativePerformanceTrace(enabled: true, capacity: 2, clock: { 10 })
      for decision: RadiusNativePerformanceTrace.TabReveal.Decision in [.unchangedPrimary, .noPrimary, .noNormalRow] {
        trace.recordTabReveal(nativeRevision: 1, nativeLayoutRevision: 2,
          details: .init(decision: decision, activeTabId: nil, previousRevealedTabId: 3,
                         rowReconciliationAnimated: false, request: nil))
      }
      let snapshot = trace.snapshot()
      XCTAssertEqual(snapshot.samples.map { $0.tabReveal?.decision }, [.noPrimary, .noNormalRow])
      XCTAssertEqual(snapshot.samples.map(\.sequence), [2, 3])
      XCTAssertEqual(snapshot.overwrittenSamples, 1)
      XCTAssertTrue(snapshot.samples.allSatisfy { $0.durationNanoseconds == nil && $0.tabReveal?.request == nil })
    }
  }

  func testRevealRejectsReversedClockBeforeEvaluatingGeometry() async {
    await MainActor.run {
      let trace = RadiusNativePerformanceTrace(enabled: true, clock: { 1 })
      func unexpectedPayload() -> RadiusNativePerformanceTrace.TabReveal {
        XCTFail("Invalid clock evaluated geometry")
        return .init(decision: .noNormalRow, activeTabId: 9, previousRevealedTabId: 3,
                     rowReconciliationAnimated: false, request: nil)
      }
      trace.recordTabReveal(startedAt: 2, nativeRevision: 1, nativeLayoutRevision: 2, details: unexpectedPayload())
      XCTAssertTrue(trace.snapshot().samples.isEmpty)
      XCTAssertEqual(trace.snapshot().invalidClockSamples, 1)
    }
  }

  func testOldSampleWithoutRevealPayloadStillDecodes() async throws {
    try await MainActor.run {
      let bytes = Data(#"{"sequence":1,"stage":"layout","timestampNanoseconds":10,"durationNanoseconds":2}"#.utf8)
      let sample = try JSONDecoder().decode(RadiusNativePerformanceTrace.Sample.self, from: bytes)
      XCTAssertNil(sample.tabReveal)
      XCTAssertEqual(sample.stage, .layout)
    }
  }
}

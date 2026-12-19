import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusTabDragLandingTests: XCTestCase {
  private func rows(in view: NSView) -> [RadiusNativeTabRowView] {
    view.subviews.flatMap { (($0 as? RadiusNativeTabRowView).map { [$0] } ?? []) + rows(in: $0) }
  }

  private func event(_ type: NSEvent.EventType, at point: CGPoint) -> NSEvent {
    NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
  }

  @MainActor
  func testLandingHandsOffOnAnimationCompletionAndSurvivesSnapshot() throws {
    for destinationKind in ["normal", "pinned", "grouped", "grouped-member"] {
      try checkLanding(destinationKind: destinationKind)
    }
  }

  @MainActor
  private func checkLanding(destinationKind: String) throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let host = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(host)
    var time = 0.0
    let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
    let coordinator = RadiusTabMotionCoordinator(rowClock: clock)
    let state = RadiusNativeBrowserShellState(shellId: "landing-clock", activeTabId: 1, tabs: [
      .init(tabId: 1, title: "Dragged", active: true), .init(tabId: 2, title: "Other"),
      .init(tabId: 3, title: "Last", pinned: destinationKind == "pinned"),
    ], tabGroups: destinationKind.hasPrefix("grouped")
      ? [.init(id: "g", name: "Group", tabIds: destinationKind == "grouped-member" ? [1, 3] : [3])] : [])
    let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
      intentDelivery: .legacyJSON { _ in }, motionCoordinator: coordinator)
    controller.debugSetReducedMotion(false)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.contentView!.layoutSubtreeIfNeeded()
    let source = try XCTUnwrap(rows(in: host.superview!).first { $0.item.tabIds == [1] })
    let target = try XCTUnwrap(rows(in: host.superview!).first { $0.item.tabIds == [3] && $0.item.kind != .groupHeader })
    let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
    let destination = destinationKind == "grouped-member"
      ? source.convert(CGPoint(x: 20, y: 27), to: nil)
      : target.convert(CGPoint(x: 20, y: target.bounds.maxY - 2), to: nil)
    source.mouseDown(with: event(.leftMouseDown, at: press))
    source.mouseDragged(with: event(.leftMouseDragged, at: destination))
    let ghost = try XCTUnwrap(rows(in: host.superview!).first { $0.item.id.hasPrefix("drag-ghost:") })
    source.mouseUp(with: event(.leftMouseUp, at: destination))
    XCTAssertNotNil(ghost.superview)
    let headers = rows(in: host.superview!).filter { $0.item.kind == .groupHeader }
    if destinationKind.hasPrefix("grouped") { XCTAssertEqual(headers.count, 1) }
    for header in headers {
      if destinationKind == "grouped-member" { XCTAssertTrue(header.item.tabIds.contains(1)) }
      XCTAssertEqual(header.layer?.opacity, 1, "Group title and controls are not replicas of the dragged tab")
    }
    controller.update(state: state, animated: false)
    let landing = try XCTUnwrap(rows(in: host.superview!).first {
      $0.item.tabIds == [1] && !$0.item.id.hasPrefix("drag-ghost:")
    })
    XCTAssertEqual(landing.layer?.opacity, 0, "Snapshot cannot expose a second copy during landing")
    XCTAssertFalse(landing.selectionManagedExternally,
      "The selected glass and hover fill must remain inside the hidden row, not paint beneath the replica")
    XCTAssertNil(controller.debugSelectionHighlightFrame, "No second glass surface underneath the moving replica")
    let liftedScale = ghost.layer?.transform.m11 ?? 1
    time = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 2000
    clock.advance()
    for header in headers {
      XCTAssertEqual(header.layer?.opacity, 1, "Snapshot and landing frames must not hide the group header")
    }
    XCTAssertNotNil(ghost.superview, "Keep visual ownership until the last animation frame")
    XCTAssertGreaterThan(ghost.layer?.zPosition ?? 0, 1, "Replica stays above the sidebar until handoff")
    XCTAssertLessThanOrEqual(ghost.layer?.transform.m11 ?? 1, max(1, liftedScale))
    time = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1000 + 0.001
    clock.advance()
    XCTAssertNil(ghost.superview, "Completion, not a wall-clock timer, returns ownership to the row")
    XCTAssertEqual(landing.layer?.opacity, 1)
    XCTAssertTrue(landing.selectionManagedExternally, "Restore shared selection without another move")
    XCTAssertNotNil(controller.debugSelectionHighlightFrame)
    XCTAssertEqual(ghost.layer?.transform.m11, 1)
    XCTAssertFalse(window.isVisible)
  }

  @MainActor
  func testFastRedragRetiresOldLandingWithoutUnhidingNewSource() throws {
    try exerciseInterruptedLanding { controller, source, target, oldGhost, _, advance in
      let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
      let destination = target.convert(CGPoint(x: 20, y: 17), to: nil)
      source.mouseDown(with: self.event(.leftMouseDown, at: press))
      source.mouseDragged(with: self.event(.leftMouseDragged, at: destination))
      XCTAssertNil(oldGhost.superview, "A second gesture must retire the first replica immediately")
      XCTAssertEqual(source.layer?.opacity, 0)
      let secondGhost = controller.debugDragGhostFrame
      advance(1)
      XCTAssertEqual(source.layer?.opacity, 0, "The retired completion cannot unhide the new source")
      XCTAssertEqual(controller.debugDragGhostFrame?.minY, secondGhost?.minY)
    }
  }

  @MainActor
  func testDetachmentRetiresLandingWithoutWaitingForTimer() throws {
    try exerciseInterruptedLanding { controller, _, _, ghost, clock, advance in
      controller.detach()
      XCTAssertNil(ghost.superview)
      XCTAssertEqual(clock.activeCount, 0)
      advance(1)
      XCTAssertNil(ghost.superview)
    }
  }

  @MainActor
  func testReduceMotionDuringLandingFinishesImmediately() throws {
    try exerciseInterruptedLanding { controller, source, _, ghost, _, advance in
      controller.debugSetReducedMotion(true)
      XCTAssertNil(ghost.superview)
      XCTAssertEqual(source.layer?.opacity, 1)
      advance(1)
      XCTAssertNil(ghost.superview)
    }
  }

  @MainActor
  func testSplitReplacementDuringLandingCompletesRetiringRowRemoval() throws {
    try exerciseInterruptedLanding(split: true) { controller, landing, _, ghost, _, advance in
      XCTAssertEqual(landing.item.tabIds, [1, 2])
      advance(0.04)
      let root = try XCTUnwrap(landing.window?.contentView)
      let replacement = RadiusNativeBrowserShellState(nativeRevision: 1, shellId: "landing-interruption", activeTabId: 1, tabs: [
        .init(tabId: 1, title: "Dragged", active: true), .init(tabId: 2, title: "Other"),
        .init(tabId: 3, title: "Last"),
      ], splitLayout: .init(slots: (1...3).map {
        .init(id: "separated-\($0)", root: .leaf(id: "cell-\($0)", tabId: $0))
      }))
      controller.update(state: replacement, animated: true)
      XCTAssertNotNil(landing.superview, "Exercise an animated exit, not synchronous removal")
      XCTAssertNotNil(ghost.superview)
      advance(0.081)
      XCTAssertNil(ghost.superview)
      XCTAssertLessThan(landing.layer?.opacity ?? 1, 1, "Landing completion must not reset the retiring split's exit fade")
      advance(0.3)
      XCTAssertNil(landing.superview, "The exit fade completion must remove the old view and its hit targets")
      let remaining = self.rows(in: root).filter { $0.item.kind != .groupHeader }
      XCTAssertFalse(remaining.contains { $0 === landing })
      for id in [1, 2] {
        let tab = try XCTUnwrap(remaining.first { $0.item.tabIds == [id] }, "Rows: \(remaining.map { $0.item.tabIds })")
        XCTAssertEqual(tab.layer?.opacity, 1)
        XCTAssertEqual(remaining.filter { $0.item.tabIds.contains(id) }.count, 1)
      }
    }
  }

  @MainActor
  private func exerciseInterruptedLanding(split: Bool = false, _ body: (RadiusNativeBrowserShellController,
    RadiusNativeTabRowView, RadiusNativeTabRowView, RadiusNativeTabRowView,
    RadiusRowAnimationClock, (Double) -> Void) throws -> Void) throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let host = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(host)
    var time = 0.0
    let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
    let coordinator = RadiusTabMotionCoordinator(rowClock: clock)
    let state = RadiusNativeBrowserShellState(shellId: "landing-interruption", activeTabId: 1, tabs: [
      .init(tabId: 1, title: "Dragged", active: true), .init(tabId: 2, title: "Other"),
      .init(tabId: 3, title: "Last"),
    ], splitLayout: split ? .init(slots: [.init(id: "pair", root: .split(id: "split", axis: .horizontal,
      children: [.leaf(id: "one", tabId: 1), .leaf(id: "two", tabId: 2)], sizes: [0.5, 0.5]))]) : .init())
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
      intentDelivery: .legacyJSON { intents.append($0) }, motionCoordinator: coordinator)
    controller.debugSetReducedMotion(false)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.contentView!.layoutSubtreeIfNeeded()
    let source = try XCTUnwrap(rows(in: window.contentView!).first { $0.item.tabIds.contains(1) })
    let receiver = split ? try XCTUnwrap(source.contextMenuSourceView(forTabId: 1)) : source
    let target = try XCTUnwrap(rows(in: window.contentView!).first { $0.item.tabIds == [3] })
    let press = receiver.convert(CGPoint(x: 20, y: 17), to: nil)
    let destination = target.convert(CGPoint(x: 20, y: target.bounds.maxY - 2), to: nil)
    receiver.mouseDown(with: event(.leftMouseDown, at: press))
    receiver.mouseDragged(with: event(.leftMouseDragged, at: destination))
    let ghost = try XCTUnwrap(rows(in: window.contentView!).first { $0.item.id.hasPrefix("drag-ghost:") })
    receiver.mouseUp(with: event(.leftMouseUp, at: destination))
    if split {
      let commandId = try XCTUnwrap(intents.last { $0["action"] as? String == "reorder-tab" }?["commandId"] as? String)
      XCTAssertTrue(controller.acknowledge(commandResult: .init(shellId: state.shellId,
        commandId: commandId, sourceRevision: state.revision, sourceNativeRevision: state.nativeRevision,
        sourceNativeLayoutRevision: state.nativeLayoutRevision, status: .accepted, acceptedRevision: 1,
        acceptedLayoutRevision: state.nativeLayoutRevision, message: nil)))
    }
    let landing = try XCTUnwrap(rows(in: window.contentView!).first {
      $0.item.tabIds == ghost.item.tabIds && !$0.item.id.hasPrefix("drag-ghost:")
    })
    let nextTarget = try XCTUnwrap(rows(in: window.contentView!).first { $0.item.tabIds == [split ? 3 : 2] })
    try body(controller, landing, nextTarget, ghost, clock, { time = $0; clock.advance() })
    XCTAssertFalse(window.isVisible)
  }
}

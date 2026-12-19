import AppKit
import XCTest
@testable import RadiusNativeTabs

/// A press selects the tab. Dragging that tab out of the sidebar hands the
/// page back to the previously selected tab; the dragged row then carries a
/// lighter emphasis. The replica keeps its lift and sits on whole pixels.
@MainActor final class RadiusNativeTabDragSelectionTests: XCTestCase {
  @MainActor private final class Fixture {
    let window: NSWindow
    let root: NSView
    let controller: RadiusNativeBrowserShellController
    let clock: RadiusRowAnimationClock
    var intents: [[String: Any]] = []
    init(active: Int = 1, reducedMotion: Bool = false) {
      _ = NSApplication.shared
      window = NSWindow(contentRect: .init(x: 0, y: 0, width: 900, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let host = NSView(frame: window.contentView!.bounds)
      window.contentView!.addSubview(host)
      root = window.contentView!
      let box = TimeBox()
      clock = RadiusRowAnimationClock(now: { box.value }, automaticallyDriven: false)
      timeBox = box
      var sink: (([String: Any]) -> Void)?
      controller = RadiusNativeBrowserShellController(sourceView: host, state: Self.state(active: active),
        intentDelivery: .legacyJSON { sink?($0) }, motionCoordinator: RadiusTabMotionCoordinator(rowClock: clock))
      sink = { [weak self] in self?.intents.append($0) }
      controller.debugSetReducedMotion(reducedMotion)
      XCTAssertTrue(controller.attach())
      root.layoutSubtreeIfNeeded()
    }
    private final class TimeBox { var value = 0.0 }
    private let timeBox: TimeBox
    func tearDown() { controller.detach(); window.close() }
    static let titles = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"]
    static func state(active: Int, order: [Int] = Array(1...6), revision: Int = 0) -> RadiusNativeBrowserShellState {
      .init(revision: revision, nativeRevision: revision, shellId: "drag-selection", activeTabId: active,
        tabs: order.map { .init(tabId: $0, title: titles[$0 - 1], active: $0 == active) })
    }
    func advance(_ seconds: Double) {
      let steps = max(1, Int(seconds * 120))
      for _ in 0..<steps { timeBox.value += 1.0 / 120; clock.advance(); root.layoutSubtreeIfNeeded() }
    }
    func views() -> [NSView] {
      func all(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + all($0) } }
      return all(root)
    }
    func rows() -> [RadiusNativeTabRowView] { views().compactMap { $0 as? RadiusNativeTabRowView } }
    func row(_ tab: Int) -> RadiusNativeTabRowView {
      rows().first { $0.item.tabIds == [tab] && !$0.item.id.hasPrefix("drag-ghost") && ($0.layer?.opacity ?? 1) > 0 }
        ?? rows().first { $0.item.tabIds == [tab] && !$0.item.id.hasPrefix("drag-ghost") }!
    }
    var ghost: RadiusNativeTabRowView? { rows().first { $0.item.id.hasPrefix("drag-ghost") } }
    func event(_ type: NSEvent.EventType, _ point: CGPoint) -> NSEvent {
      NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
        windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)!
    }
    var activations: [Int] {
      intents.filter { $0["action"] as? String == "activate-tab" }.compactMap { $0["tabId"] as? Int }
    }
    func point(in row: RadiusNativeTabRowView, y fraction: CGFloat = 0.5) -> CGPoint {
      row.convert(CGPoint(x: 40, y: row.bounds.height * fraction), to: nil)
    }
  }

  func testPressSelectsAndRemembersThePreviousTab() {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    let source = fixture.row(3)
    let press = fixture.point(in: source)
    source.mouseDown(with: fixture.event(.leftMouseDown, press))
    XCTAssertEqual(fixture.activations, [3], "Mouse-down selects the tab")
    source.mouseUp(with: fixture.event(.leftMouseUp, press))
    XCTAssertEqual(fixture.activations, [3], "A plain click selects exactly once")
  }

  func testDraggingAPressedTabOutOfTheSidebarRestoresThePreviousTabOnce() throws {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    let source = fixture.row(3)
    let press = fixture.point(in: source)
    source.mouseDown(with: fixture.event(.leftMouseDown, press))
    fixture.controller.update(state: Fixture.state(active: 3, revision: 1), animated: false)
    // Inside the sidebar the dragged tab is the selected one.
    source.mouseDragged(with: fixture.event(.leftMouseDragged, CGPoint(x: press.x, y: press.y - 20)))
    let ghost = try XCTUnwrap(fixture.ghost)
    XCTAssertEqual(fixture.controller.debugDragPriorActiveTabId, 1)
    XCTAssertFalse(fixture.controller.dragRestoredPriorTab)
    XCTAssertFalse(ghost.secondaryDragEmphasis)
    XCTAssertEqual(fixture.activations, [3])
    // Leaving it hands the page back to the tab selected before the press.
    for step in 1...8 {
      source.mouseDragged(with: fixture.event(.leftMouseDragged,
        CGPoint(x: press.x + CGFloat(step) * 60, y: press.y - 20)))
    }
    XCTAssertTrue(fixture.controller.dragRestoredPriorTab)
    XCTAssertEqual(fixture.activations, [3, 1], "Always restore the previous tab, exactly once")
    XCTAssertTrue(ghost.secondaryDragEmphasis, "The dragged tab is no longer the selected one")
    fixture.controller.update(state: Fixture.state(active: 1, revision: 2), animated: false)
    // Re-entering the sidebar keeps the previous tab selected and its pill painted.
    for step in (0...7).reversed() {
      source.mouseDragged(with: fixture.event(.leftMouseDragged,
        CGPoint(x: press.x + CGFloat(step) * 60, y: press.y - 20)))
    }
    fixture.advance(0.3)
    XCTAssertEqual(fixture.activations, [3, 1], "Re-entry does not re-select the dragged tab")
    let previous = fixture.row(1)
    XCTAssertFalse(previous.dragPreviewOwnsSelection, "The restored tab paints its own selection during the drag")
    XCTAssertTrue(previous.item.active)
    XCTAssertTrue(fixture.row(2).dragPreviewOwnsSelection)
    XCTAssertEqual(try XCTUnwrap(fixture.ghost).debugBackgroundOpacity,
      RadiusNativeTabRowView.secondaryDragEmphasisOpacity, accuracy: 0.001,
      "The dragged row is a lighter version of the selected pill")
    source.mouseUp(with: fixture.event(.leftMouseUp, CGPoint(x: press.x, y: press.y - 20)))
    fixture.advance(0.5)
    XCTAssertEqual(fixture.activations, [3, 1], "Dropping back in the sidebar leaves the previous tab selected")
    XCTAssertNil(fixture.controller.debugDragPriorActiveTabId)
  }

  func testDraggingTheAlreadySelectedTabNeverRestoresAnything() throws {
    let fixture = Fixture(active: 3)
    defer { fixture.tearDown() }
    let source = fixture.row(3)
    let press = fixture.point(in: source)
    source.mouseDown(with: fixture.event(.leftMouseDown, press))
    for step in 1...8 {
      source.mouseDragged(with: fixture.event(.leftMouseDragged,
        CGPoint(x: press.x + CGFloat(step) * 60, y: press.y - 20)))
    }
    XCTAssertNil(fixture.controller.debugDragPriorActiveTabId)
    XCTAssertFalse(fixture.controller.dragRestoredPriorTab)
    XCTAssertEqual(fixture.activations, [3])
    XCTAssertEqual(fixture.ghost?.secondaryDragEmphasis, false)
    source.mouseUp(with: fixture.event(.leftMouseUp, press))
  }

  func testAPreviousTabFromAnEarlierPressIsNotReusedByALaterDrag() throws {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    let first = fixture.row(3)
    let press = fixture.point(in: first)
    first.mouseDown(with: fixture.event(.leftMouseDown, press))
    first.mouseUp(with: fixture.event(.leftMouseUp, press))
    fixture.controller.update(state: Fixture.state(active: 3, revision: 1), animated: false)
    // Second press lands on the tab that is now selected: nothing to restore.
    let again = fixture.row(3)
    let point = fixture.point(in: again)
    again.mouseDown(with: fixture.event(.leftMouseDown, point))
    for step in 1...8 {
      again.mouseDragged(with: fixture.event(.leftMouseDragged,
        CGPoint(x: point.x + CGFloat(step) * 60, y: point.y - 20)))
    }
    XCTAssertFalse(fixture.controller.dragRestoredPriorTab)
    XCTAssertEqual(fixture.activations, [3, 3])
    again.mouseUp(with: fixture.event(.leftMouseUp, point))
  }

  /// Press tab 3 with tab 1 selected, then release over the page in the same
  /// run-loop turn: the restore has been requested but its state is not here.
  private func releaseOverPageBeforeRestoreArrives(_ fixture: Fixture) -> RadiusNativeTabRowView {
    let source = fixture.row(3)
    let press = fixture.point(in: source)
    source.mouseDown(with: fixture.event(.leftMouseDown, press))
    fixture.controller.update(state: Fixture.state(active: 3, revision: 1), animated: false)
    source.mouseDragged(with: fixture.event(.leftMouseDragged, CGPoint(x: press.x, y: press.y - 20)))
    let outside = CGPoint(x: press.x + 480, y: press.y - 20)
    source.mouseDragged(with: fixture.event(.leftMouseDragged, CGPoint(x: press.x + 240, y: press.y - 20)))
    source.mouseUp(with: fixture.event(.leftMouseUp, outside))
    return source
  }

  func testReleaseOverThePageWaitsForTheRestoredTabBeforeResolvingTheDrop() throws {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    _ = releaseOverPageBeforeRestoreArrives(fixture)
    XCTAssertEqual(fixture.activations, [3, 1])
    XCTAssertTrue(fixture.controller.debugAwaitingRestoreBeforePaneRelease,
      "A drop resolved now would target the dragged tab's own page")
    XCTAssertNotNil(fixture.controller.debugDragSessionID, "The gesture is held, not committed or cancelled")
    // An unrelated state that still shows the dragged tab does not release it.
    fixture.controller.update(state: Fixture.state(active: 3, revision: 2), animated: false)
    XCTAssertTrue(fixture.controller.debugAwaitingRestoreBeforePaneRelease)
    // The restored state does: the same release point is resolved again.
    fixture.controller.update(state: Fixture.state(active: 1, revision: 3), animated: false)
    XCTAssertFalse(fixture.controller.debugAwaitingRestoreBeforePaneRelease)
    XCTAssertNil(fixture.controller.debugDragSessionID)
    XCTAssertEqual(fixture.activations, [3, 1])
  }

  func testAcknowledgedRestoreReleasesOnceItsRevisionIsRendered() throws {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    _ = releaseOverPageBeforeRestoreArrives(fixture)
    let restore = try XCTUnwrap(fixture.intents.last {
      $0["action"] as? String == "activate-tab" && $0["tabId"] as? Int == 1
    })
    let commandId = try XCTUnwrap(restore["commandId"] as? String)
    _ = fixture.controller.acknowledge(commandResult: .init(shellId: "drag-selection", commandId: commandId,
      sourceRevision: 1, sourceNativeRevision: 1, sourceNativeLayoutRevision: 0, status: .accepted,
      acceptedRevision: 5, acceptedLayoutRevision: nil, message: nil))
    XCTAssertTrue(fixture.controller.debugAwaitingRestoreBeforePaneRelease, "Accepted, but revision 5 is not rendered yet")
    fixture.controller.update(state: Fixture.state(active: 1, revision: 4), animated: false)
    XCTAssertTrue(fixture.controller.debugAwaitingRestoreBeforePaneRelease)
    fixture.controller.update(state: Fixture.state(active: 1, revision: 5), animated: false)
    XCTAssertFalse(fixture.controller.debugAwaitingRestoreBeforePaneRelease)
    XCTAssertNil(fixture.controller.debugDragSessionID)
  }

  func testAcknowledgementWithoutARevisionStillWaitsForTheRestoredState() throws {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    _ = releaseOverPageBeforeRestoreArrives(fixture)
    let restore = try XCTUnwrap(fixture.intents.last {
      $0["action"] as? String == "activate-tab" && $0["tabId"] as? Int == 1
    })
    _ = fixture.controller.acknowledge(commandResult: .init(shellId: "drag-selection",
      commandId: try XCTUnwrap(restore["commandId"] as? String),
      sourceRevision: 1, sourceNativeRevision: 1, sourceNativeLayoutRevision: 0, status: .accepted,
      acceptedRevision: nil, acceptedLayoutRevision: nil, message: nil))
    XCTAssertTrue(fixture.controller.debugAwaitingRestoreBeforePaneRelease,
      "The reply can precede the state; the rendered state still shows the dragged tab")
    XCTAssertNotNil(fixture.controller.debugDragSessionID)
    fixture.controller.update(state: Fixture.state(active: 3, revision: 2), animated: false)
    XCTAssertTrue(fixture.controller.debugAwaitingRestoreBeforePaneRelease)
    fixture.controller.update(state: Fixture.state(active: 1, revision: 3), animated: false)
    XCTAssertFalse(fixture.controller.debugAwaitingRestoreBeforePaneRelease)
    XCTAssertNil(fixture.controller.debugDragSessionID)
  }

  func testRejectedOrUnansweredRestoreReturnsTheDragToItsSource() throws {
    let rejected = Fixture(active: 1)
    defer { rejected.tearDown() }
    _ = releaseOverPageBeforeRestoreArrives(rejected)
    let restore = try XCTUnwrap(rejected.intents.last { $0["action"] as? String == "activate-tab" })
    _ = rejected.controller.acknowledge(commandResult: .init(shellId: "drag-selection",
      commandId: try XCTUnwrap(restore["commandId"] as? String),
      sourceRevision: 1, sourceNativeRevision: 1, sourceNativeLayoutRevision: 0, status: .rejected,
      acceptedRevision: nil, acceptedLayoutRevision: nil, message: "gone"))
    XCTAssertFalse(rejected.controller.debugAwaitingRestoreBeforePaneRelease)
    XCTAssertNil(rejected.controller.debugDragSessionID, "No previous page to place the tab beside")

    let silent = Fixture(active: 1)
    defer { silent.tearDown() }
    silent.controller.sidebarPaneReleaseRestoreTimeout = 0.05
    _ = releaseOverPageBeforeRestoreArrives(silent)
    XCTAssertTrue(silent.controller.debugAwaitingRestoreBeforePaneRelease)
    RunLoop.current.run(until: Date().addingTimeInterval(0.3))
    XCTAssertFalse(silent.controller.debugAwaitingRestoreBeforePaneRelease)
    XCTAssertNil(silent.controller.debugDragSessionID, "A restore that never answers cannot hold the gesture")
  }

  func testLiftSurvivesPointerMovesAndScalesAboutTheCentre() throws {
    let fixture = Fixture(active: 1, reducedMotion: true)
    defer { fixture.tearDown() }
    let source = fixture.row(3)
    let press = fixture.point(in: source)
    source.mouseDown(with: fixture.event(.leftMouseDown, press))
    source.mouseDragged(with: fixture.event(.leftMouseDragged, CGPoint(x: press.x, y: press.y - 12)))
    let ghost = try XCTUnwrap(fixture.ghost)
    let lift = CGFloat(RadiusNativeMotionConfiguration.radiusDefaults.dragLiftScale)
    XCTAssertGreaterThan(lift, 1)
    for step in 0..<12 {
      source.mouseDragged(with: fixture.event(.leftMouseDragged,
        CGPoint(x: press.x, y: press.y - 12 - CGFloat(step) * 0.7)))
      let transform = try XCTUnwrap(ghost.layer?.transform)
      XCTAssertEqual(transform.m11, lift, accuracy: 0.0001,
        "AppKit resets the backing layer's transform on every frame change")
      XCTAssertEqual(transform.m22, lift, accuracy: 0.0001)
      // The bounds centre is a fixed point of the transform: no sideways push.
      let anchor = ghost.layer!.anchorPoint
      let cx = ghost.bounds.width * (0.5 - anchor.x), cy = ghost.bounds.height * (0.5 - anchor.y)
      XCTAssertEqual(cx * transform.m11 + transform.m41, cx, accuracy: 0.001)
      XCTAssertEqual(cy * transform.m22 + transform.m42, cy, accuracy: 0.001)
    }
    source.mouseUp(with: fixture.event(.leftMouseUp, CGPoint(x: press.x, y: press.y - 20)))
  }

  func testReplicaFollowsAFractionalPointerOnWholePixels() throws {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    let source = fixture.row(3)
    let press = fixture.point(in: source)
    source.mouseDown(with: fixture.event(.leftMouseDown, press))
    for step in 1...30 {
      source.mouseDragged(with: fixture.event(.leftMouseDragged,
        CGPoint(x: press.x, y: press.y - 6 - CGFloat(step) * 0.37)))
      let ghost = try XCTUnwrap(fixture.ghost)
      let scale = fixture.window.backingScaleFactor
      let y = ghost.frame.minY * scale
      XCTAssertEqual(y, y.rounded(), accuracy: 0.0001,
        "Title and glass round differently at a fractional origin and step apart")
    }
    source.mouseUp(with: fixture.event(.leftMouseUp, press))
  }

  func testDroppedRowStaysAboveTheSelectionGlassBeforeTheReorderedStateArrives() throws {
    let fixture = Fixture(active: 1)
    defer { fixture.tearDown() }
    let source = fixture.row(1)
    let target = fixture.row(4)
    let press = fixture.point(in: source)
    let destination = fixture.point(in: target, y: 0.8)
    source.mouseDown(with: fixture.event(.leftMouseDown, press))
    for step in 1...30 {
      let y = press.y + (destination.y - press.y) * CGFloat(step) / 30
      source.mouseDragged(with: fixture.event(.leftMouseDragged, CGPoint(x: press.x, y: y)))
      fixture.advance(1.0 / 120)
    }
    source.mouseUp(with: fixture.event(.leftMouseUp, destination))
    XCTAssertTrue(fixture.intents.contains { $0["action"] as? String == "reorder-tab" })
    // The landing finishes before the renderer answers with the new order.
    fixture.advance(0.5)
    XCTAssertNil(fixture.ghost)
    let landed = fixture.row(1)
    XCTAssertEqual(landed.layer?.opacity, 1)
    XCTAssertNotNil(fixture.controller.debugSelectionHighlightFrame)
    XCTAssertEqual(landed.layer?.zPosition, 1,
      "At z 0 the shared selection glass (z 0.5) paints over the row's icon and title")
  }
}

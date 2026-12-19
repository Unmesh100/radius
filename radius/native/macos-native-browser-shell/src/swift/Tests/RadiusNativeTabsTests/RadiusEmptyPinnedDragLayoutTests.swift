import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusEmptyPinnedDragLayoutTests: XCTestCase {
  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func event(_ type: NSEvent.EventType, at point: CGPoint) -> NSEvent {
    NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
      windowNumber: 0, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
  }

  func testEarlierActivationOnlyExtendsTheEmptySectionAndDoesNotFollowPreviewExpansion() throws {
    for initiallyPinned in [false, true] {
      let state = RadiusNativeBrowserShellState(shellId: "pin-boundary", tabs: [
        .init(tabId: 1, title: "One", pinned: initiallyPinned),
        .init(tabId: 2, title: "Dragged"),
      ])
      let scene = RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
      let source = try XCTUnwrap(scene.rows.first { $0.tabIds == [2] })
      var machine = RadiusTabDragPlacementMachine()
      machine.begin(source: source, draggedTabIds: [2], state: state,
        point: CGPoint(x: 100, y: 300))
      func update(y: CGFloat, header: CGFloat) throws -> RadiusTabDragPlacementDecision {
        try XCTUnwrap(machine.update(point: CGPoint(x: 100, y: y),
          draggedFrame: CGRect(x: 8, y: y - 17, width: 230, height: 34),
          state: state, items: scene.pinnedRows + scene.rows, projectsHeaderTop: header,
          projectsBoundaryMaxY: header + 80, sidebarWidth: 248))
      }
      let outside = try update(y: scene.projectsHeaderTop + 25, header: scene.projectsHeaderTop)
      guard case .normal = outside.placement else { return XCTFail("The activation band must stay bounded") }
      let near = try update(y: scene.projectsHeaderTop + 20, header: scene.projectsHeaderTop)
      if initiallyPinned {
        guard case .normal = near.placement else { return XCTFail("Existing tiles keep their original boundary") }
      } else {
        XCTAssertEqual(near.placement, .pinnedTab(index: 0))
        let projectedHeader = scene.projectsHeaderTop + 44
        let held = try update(y: scene.projectsHeaderTop + 20, header: projectedHeader)
        XCTAssertEqual(held.placement, .pinnedTab(index: 0))
        let exited = try update(y: scene.projectsHeaderTop + 25, header: projectedHeader)
        guard case .normal = exited.placement else { return XCTFail("Preview expansion must not extend the activation band") }
      }
    }
  }

  func testFirstPinnedPreviewMakesRoomAndCancellationRestoresIt() throws {
    for reducedMotion in [false, true] {
      _ = NSApplication.shared
      let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let root = try XCTUnwrap(window.contentView)
      let host = NSView(frame: root.bounds)
      root.addSubview(host)
      var time = 0.0
      let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
      var intents: [[String: Any]] = []
      let state = RadiusNativeBrowserShellState(shellId: "empty-pin-preview", activeTabId: 3,
        tabs: (1...3).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == 3) })
      let controller = RadiusNativeBrowserShellController(sourceView: host, state: state,
        intentDelivery: .legacyJSON { intents.append($0) },
        motionCoordinator: .init(rowClock: clock))
      controller.debugSetReducedMotion(reducedMotion)
      XCTAssertTrue(controller.attach())
      defer { controller.detach() }
      root.layoutSubtreeIfNeeded()
      time = 1; clock.advance()
      let rows = descendants(root).compactMap { $0 as? RadiusNativeTabRowView }
      let source = try XCTUnwrap(rows.first { $0.item.tabIds == [3] })
      let scroll = try XCTUnwrap(source.enclosingScrollView)
      let initialFrame = scroll.frame
      let initialScene = RadiusSidebarSceneBuilder.build(state: state, style: .sidebarBrowser)
      let destination = CGPoint(x: 180, y: root.bounds.height - initialScene.projectsHeaderTop - 20)
      let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
      source.mouseDown(with: event(.leftMouseDown, at: press))
      source.mouseDragged(with: event(.leftMouseDragged, at: destination))
      XCTAssertEqual(controller.debugDragPlacement, .pinnedTab(index: 0))
      if !reducedMotion { XCTAssertEqual(scroll.frame, initialFrame, "Space opens with the shared animation") }
      time = 1.04; clock.advance()
      let midway = scroll.frame
      XCTAssertGreaterThan(midway.minY, initialFrame.minY, "The empty pinned preview must move the tab list down")
      controller.update(state: state, animated: false)
      XCTAssertEqual(scroll.frame, midway, "A native snapshot must not snap the preview animation")
      source.mouseDragged(with: event(.leftMouseDragged, at: destination))
      time = 1.09; clock.advance()
      let pinnedState = RadiusNativeBrowserShellState(shellId: state.shellId, activeTabId: 3,
        tabs: [.init(tabId: 3, title: "Tab 3", active: true, pinned: true)] + Array(state.tabs.prefix(2)))
      let pinnedScene = RadiusSidebarSceneBuilder.build(state: pinnedState, style: .sidebarBrowser)
      let expansion = pinnedScene.projectsHeaderTop - initialScene.projectsHeaderTop
      XCTAssertEqual(scroll.frame.minY, initialFrame.minY + expansion, accuracy: 0.01)
      XCTAssertEqual(scroll.frame.height, initialFrame.height - expansion, accuracy: 0.01)
      source.mouseDragged(with: event(.leftMouseDragged, at: press))
      time = 1.18; clock.advance()
      XCTAssertEqual(scroll.frame, initialFrame, "Leaving the pinned area removes its preview space")
      source.mouseDragged(with: event(.leftMouseDragged, at: destination))
      time = 1.27; clock.advance()
      XCTAssertEqual(controller.debugDragPlacement, .pinnedTab(index: 0))
      XCTAssertEqual(scroll.frame.minY, initialFrame.minY + expansion, accuracy: 0.01)
      let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
        modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
        characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
      source.keyDown(with: escape)
      time = 1.36; clock.advance()
      XCTAssertEqual(scroll.frame, initialFrame)
      XCTAssertNil(controller.debugDragPlacement)
      XCTAssertTrue(intents.filter { $0["action"] as? String == "reorder-tab" }.isEmpty)
      XCTAssertFalse(window.isVisible)
    }
  }
}

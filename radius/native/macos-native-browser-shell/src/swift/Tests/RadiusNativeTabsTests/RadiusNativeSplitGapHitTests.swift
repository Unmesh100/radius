import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSplitGapHitTests: XCTestCase {
  private final class HoverWindow: NSWindow {
    var pointer = NSPoint(x: -100, y: -100)
    override var isKeyWindow: Bool { true }
    override var mouseLocationOutsideOfEventStream: NSPoint { pointer }
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  func testSplitGapClicksFocusHoveredPaneWithoutExtendingCloseButtons() throws {
    _ = NSApplication.shared
    for active in [1, 2, 3] {
      let window = HoverWindow(contentRect: .init(x: -12000, y: -12000, width: 1000, height: 640),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let canvas = try XCTUnwrap(window.contentView)
      let source = NSView(frame: canvas.bounds)
      canvas.addSubview(source)
      let suite = "SplitGapHit.\(UUID().uuidString)"
      let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
      let state = RadiusNativeBrowserShellState(shellId: suite, activeTabId: active, sidebarWidth: 340,
        tabs: (1...3).map { .init(tabId: $0, title: "Tab \($0)", active: $0 == active) },
        splitLayout: .init(slots: [
          .init(id: "single", root: .leaf(id: "cell-1", tabId: 1)),
          .init(id: "pair", root: .split(id: "split", axis: .horizontal,
            children: [2, 3].map { .leaf(id: "cell-\($0)", tabId: $0) }, sizes: nil))
        ], activeSlotId: active == 1 ? "single" : "pair", focusedCellId: "cell-\(active)"))
      var intents: [[String: Any]] = []
      let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
        intentDelivery: .legacyJSON { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults), applicationIsActive: { true })
      controller.debugSetReducedMotion(true)
      XCTAssertTrue(controller.attach())
      defer { controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite) }
      canvas.layoutSubtreeIfNeeded()
      let row = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
        .first { $0.item.tabIds == [2, 3] })
      let segments = try [2, 3].map { try XCTUnwrap(row.contextMenuSourceView(forTabId: $0)) }

      func event(_ type: NSEvent.EventType) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(with: type, location: window.pointer,
          modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
          eventNumber: 1, clickCount: type == .mouseMoved ? 0 : 1, pressure: type == .leftMouseDown ? 1 : 0))
      }
      func hover(_ point: CGPoint) throws {
        window.pointer = row.convert(point, to: nil)
        _ = controller.handleSidebarOverlayEvent(try event(.mouseMoved))
      }
      // Reconcile parent before child through the production event path.
      // Neither active selection nor a stale child hover may latch Close.
      for segment in segments {
        try hover(segment.convert(.init(x: 30, y: segment.bounds.midY), to: row))
        segment.layoutSubtreeIfNeeded()
        let close = try XCTUnwrap(segment.subviews.compactMap { $0 as? RadiusNativeTabChromeButton }.first)
        try hover(close.convert(.init(x: close.bounds.midX, y: close.bounds.midY), to: row))
        XCTAssertTrue(close.isPointerHovered)
        XCTAssertEqual(close.alphaValue, 1)
        for _ in 0..<2 {
          window.pointer = .init(x: 700, y: 300)
          _ = controller.handleSidebarOverlayEvent(try event(.mouseMoved))
          XCTAssertFalse(close.isPointerHovered)
          XCTAssertFalse(close.isKeyboardFocused)
          XCTAssertFalse(window.firstResponder === segment)
          XCTAssertEqual(close.alphaValue, 0)
          XCTAssertFalse(close.isEnabled)
        }
        try hover(close.convert(.init(x: close.bounds.midX, y: close.bounds.midY), to: row))
        XCTAssertTrue(window.makeFirstResponder(close))
        window.pointer = .init(x: 700, y: 300)
        _ = controller.handleSidebarOverlayEvent(try event(.mouseMoved))
        XCTAssertEqual(close.alphaValue, 1, "Keyboard control focus survives pointer exit")
        XCTAssertTrue(window.makeFirstResponder(nil))
        XCTAssertEqual(close.alphaValue, 0)
      }
      func verifyClick(_ point: CGPoint, pane: Int) throws {
        window.pointer = .init(x: -100, y: -100)
        _ = controller.handleSidebarOverlayEvent(try event(.mouseMoved))
        intents.removeAll()
        try hover(point)
        XCTAssertEqual(intents.last { $0["action"] as? String == "hover-tab" }?["tabId"] as? Int, pane)
        let hit = try XCTUnwrap(canvas.hitTest(canvas.convert(window.pointer, from: nil)))
        XCTAssertTrue(hit === segments[pane - 2], "Spacing belongs to the pane body, never its close button")
        hit.mouseDown(with: try event(.leftMouseDown))
        hit.mouseUp(with: try event(.leftMouseUp))
        let activations = intents.filter { ["activate-tab", "focus-split-cell"].contains($0["action"] as? String ?? "") }
        XCTAssertEqual(activations.count, 1, "A click must focus exactly once")
        XCTAssertEqual(activations.first?["action"] as? String, "focus-split-cell")
        XCTAssertEqual(activations.first?["tabId"] as? Int, pane)
        XCTAssertEqual(activations.first?["cellId"] as? String, "cell-\(pane)")
        XCTAssertFalse(intents.contains { $0["action"] as? String == "close-tab" })
        XCTAssertEqual(controller.state.activeTabId, active, "Focus remains native-authoritative")
      }

      for (index, segment) in segments.enumerated() {
        let pane = index + 2
        let center = segment.convert(.init(x: segment.bounds.midX, y: segment.bounds.midY), to: row)
        try verifyClick(center, pane: pane)
        let close = try XCTUnwrap(segment.subviews.compactMap { $0 as? RadiusNativeTabChromeButton }.first)
        let closeCenter = close.convert(.init(x: close.bounds.midX, y: close.bounds.midY), to: row)
        try hover(closeCenter)
        XCTAssertTrue(canvas.hitTest(canvas.convert(window.pointer, from: nil)) === close,
          "The original close button remains clickable within the pane")
        for x in [center.x, closeCenter.x] {
          for y in [-0.5, row.bounds.maxY + 0.5] {
            try verifyClick(.init(x: x, y: y), pane: pane)
          }
        }
      }
      let divider = (segments[0].frame.maxX + segments[1].frame.minX) / 2
      for x in [divider - 0.25, divider, divider + 0.25, divider] {
        let leftDistance = abs(x - segments[0].frame.midX)
        let rightDistance = abs(x - segments[1].frame.midX)
        try verifyClick(.init(x: x, y: row.bounds.midY), pane: leftDistance <= rightDistance ? 2 : 3)
      }
      XCTAssertFalse(window.isVisible)
    }
  }
}

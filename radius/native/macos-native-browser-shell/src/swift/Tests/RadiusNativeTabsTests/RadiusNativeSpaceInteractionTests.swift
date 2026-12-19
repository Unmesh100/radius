import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSpaceInteractionTests: XCTestCase {
  private final class PointerWindow: NSWindow {
    var pointer = NSPoint(x: -100, y: -100)
    override var isKeyWindow: Bool { true }
    override var mouseLocationOutsideOfEventStream: NSPoint { pointer }
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func withSpaces(pinned: Bool = false,
    _ body: (PointerWindow, [RadiusNativeBrowserShellController], [[RadiusNativeTabRowView]]) throws -> Void) throws {
    _ = NSApplication.shared
    let window = PointerWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let content = try XCTUnwrap(window.contentView)
    let suite = "SpaceInteraction.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    var shells: [RadiusNativeBrowserShellController] = []
    defer {
      shells.reversed().forEach { $0.detach() }
      XCTAssertFalse(window.isVisible, "Use process-local pointer samples without showing a window")
      window.close(); defaults.removePersistentDomain(forName: suite)
    }
    for index in 0..<3 {
      let base = index * 10, active = base + (pinned ? 1 : 2 + index % 2)
      let state = RadiusNativeBrowserShellState(shellId: "interaction-\(index)",
        spaces: (0..<3).map { .init(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == index) },
        activeTabId: active, sidebarWidth: 260,
        tabs: (1...3).map { .init(tabId: base + $0, title: $0 == 1 ? "New Chat" : "Home",
          active: base + $0 == active, pinned: pinned && $0 == 1) },
        splitLayout: .init(slots: [
          .init(id: "solo", root: .leaf(id: "solo-cell", tabId: base + 1)),
          .init(id: "split", root: .split(id: "pair", axis: .horizontal, children: [
            .leaf(id: "left", tabId: base + 2), .leaf(id: "right", tabId: base + 3)], sizes: [0.5, 0.5]))],
          activeSlotId: pinned ? "solo" : "split", focusedCellId: pinned ? "solo-cell" : index % 2 == 0 ? "left" : "right"))
      let shell = RadiusNativeBrowserShellController(sourceView: content, state: state,
        intentHandler: { _ in }, sidebarPreferenceStore: .init(defaults: defaults), applicationIsActive: { true })
      shell.debugSetReducedMotion(true)
      XCTAssertTrue(shell.attach()); XCTAssertTrue(shell.setSpacePresented(index == 0))
      shells.append(shell)
    }
    content.layoutSubtreeIfNeeded()
    let allRows = descendants(content).compactMap { $0 as? RadiusNativeTabRowView }
      .filter { $0.item.kind == .tab || $0.item.kind == .pinnedTab }
    let rows = (0..<3).map { index in
      allRows.filter { $0.item.tabIds.first.map { $0 / 10 == index } == true }
        .sorted { $0.item.tabIds[0] < $1.item.tabIds[0] }
    }
    try body(window, shells, rows)
  }

  func testKeyboardStyleSpaceSwitchKeepsSelectionOnItsOwnPageAfterStateEchoes() throws {
    for pinned in [false, true] {
      try withSpaces(pinned: pinned) { window, shells, rows in
        let host = RadiusNativeSpacePageHost.forWindow(window)
        var source = 0
        for destination in [1, 2, 0, 2, 1, 0] {
          XCTAssertTrue(shells[destination].presentSpace(from: shells[source], direction: destination > source ? 1 : -1))
          host.settle()
          // Ordinary state acknowledgements and resizing can relayout a page
          // in a signed slot without changing its native tab selection.
          let selected = try XCTUnwrap(rows[destination].first { $0.item.active })
          var ancestor = selected.superview
          while ancestor != nil && !(ancestor is RadiusNativeSpacePageView) { ancestor = ancestor?.superview }
          let page = try XCTUnwrap(ancestor)
          let expected = selected.selectionFrame(in: page)
          XCTAssertEqual(shells[destination].debugSelectionHighlightFrame, expected)
          let surface = try XCTUnwrap(descendants(page).first {
            $0.identifier?.rawValue == (pinned ? "radius.tab.selection-glide.pinned" : "radius.tab.selection-glide.document")
          })
          XCTAssertEqual(surface.convert(surface.bounds, to: page), expected)
          shells[destination].update(state: shells[destination].state, animated: false)
          XCTAssertEqual(shells[destination].debugSelectionHighlightFrame, expected)
          source = destination
        }
      }
    }
  }

  func testSwitchingRestoresStationaryPointerHoverAndIgnoresOutgoingTrackingEvents() throws {
    try withSpaces { window, shells, rows in
      let host = RadiusNativeSpacePageHost.forWindow(window)
      @MainActor func move(over row: RadiusNativeTabRowView, shell: RadiusNativeBrowserShellController) throws {
        window.pointer = row.convert(.init(x: 50, y: row.bounds.midY), to: nil)
        let event = try XCTUnwrap(NSEvent.mouseEvent(with: .mouseMoved, location: window.pointer,
          modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
          eventNumber: 1, clickCount: 0, pressure: 0))
        _ = shell.handleSidebarOverlayEvent(event)
      }
      try move(over: rows[0][0], shell: shells[0])
      XCTAssertTrue(rows[0][0].debugIsPointerHovered)
      shells.forEach { $0.debugSetReducedMotion(false) }
      var source = 0
      for destination in [1, 2, 0, 2, 1, 0] {
        let pointer = window.pointer
        XCTAssertTrue(shells[destination].presentSpace(from: shells[source], direction: destination > source ? 1 : -1))
        XCTAssertTrue(rows.flatMap { $0 }.allSatisfy { !$0.debugIsPointerHovered }, "Moving pages cannot retain hover")
        host.settle()
        XCTAssertEqual(window.pointer, pointer)
        XCTAssertEqual(rows.flatMap { $0 }.filter(\.debugIsPointerHovered).map(\.item.tabIds), [rows[destination][0].item.tabIds],
          "Landing under a stationary pointer must restore exactly one hover")
        // A queued tracking event from an outgoing row must not revive it.
        rows[source][0].onPointerHoverChanged?()
        XCTAssertFalse(rows[source][0].debugIsPointerHovered)
        try move(over: rows[destination][1], shell: shells[destination])
        let row = rows[destination][1]
        XCTAssertTrue(row.debugIsPointerHovered, "Pointer movement must reach space \(destination)'s split row")
        XCTAssertFalse(rows[destination][0].debugIsPointerHovered)
        try move(over: rows[destination][0], shell: shells[destination])
        source = destination
      }
      // A gesture cancellation and rapid keyboard retargeting use the same
      // input lifecycle as a completed switch, without requiring new movement.
      var ancestor = rows[0][0].superview
      while ancestor != nil && !(ancestor is RadiusNativeSpacePageView) { ancestor = ancestor?.superview }
      let page = try XCTUnwrap(ancestor as? RadiusNativeSpacePageView)
      host.trackSwipe(from: page, spaces: shells[0].state.spaces, translation: -70)
      XCTAssertFalse(rows[0][0].debugIsPointerHovered)
      host.cancelSwipe(from: page, animated: false)
      XCTAssertTrue(rows[0][0].debugIsPointerHovered)
      for destination in [1, 2, 0] {
        XCTAssertTrue(shells[destination].presentSpace(from: shells[source], direction: destination > source ? 1 : -1))
        source = destination
      }
      host.settle()
      XCTAssertEqual(rows.flatMap { $0 }.filter(\.debugIsPointerHovered).map(\.item.tabIds), [rows[0][0].item.tabIds])
    }
  }
}

import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeTabScrollHoverTests: XCTestCase {
  private final class HoverWindow: NSWindow {
    var pointer = NSPoint(x: -100, y: -100)
    var reportsKey = true
    override var isKeyWindow: Bool { reportsKey }
    override var mouseLocationOutsideOfEventStream: NSPoint { pointer }
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func state(shellId: String, pinnedCount: Int = 0, grouped: Bool = false,
    active: Int = 1, dark: Bool = false, revision: Int = 0) -> RadiusNativeBrowserShellState {
    .init(revision: revision, shellId: shellId, dark: dark, activeTabId: active,
      sidebarWidth: 340, singlePaneLayout: .init(enabled: true, targetWebContentsId: active),
      tabs: (1...60).map { .init(tabId: $0, title: "Test tab \($0)",
        url: "https://example.test/\($0)", active: $0 == active, pinned: $0 <= pinnedCount) },
      tabGroups: grouped ? [.init(id: "group", name: "Group", tabIds: [2, 3])] : [],
      splitLayout: .init(slots: (1...60).map { .init(id: "slot-\($0)", root:
        .leaf(id: "cell-\($0)", tabId: $0)) }, activeSlotId: "slot-\(active)", focusedCellId: "cell-\(active)"))
  }

  private func withShell(pinnedCount: Int = 0, grouped: Bool = false,
    _ body: (RadiusNativeBrowserShellController, HoverWindow,
    NSView, NSScrollView, [RadiusNativeTabRowView], () -> [[String: Any]]) throws -> Void) throws {
    _ = NSApplication.shared
    let window = HoverWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 640),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds)
    canvas.addSubview(source)
    let suite = "TabScrollHover.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let state = state(shellId: suite, pinnedCount: pinnedCount, grouped: grouped)
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentDelivery: .legacyJSON { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults),
      applicationIsActive: { true })
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    canvas.layoutSubtreeIfNeeded()
    let rows = descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
      .filter { $0.item.kind == .tab || $0.item.kind == .pinnedTab }
      .sorted { $0.item.tabIds[0] < $1.item.tabIds[0] }
    XCTAssertEqual(rows.count, 60)
    let scroll = try XCTUnwrap(rows.first { $0.item.kind == .tab }?.enclosingScrollView)
    defer {
      controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite)
    }
    try body(controller, window, canvas, scroll, rows, { intents })
    XCTAssertFalse(window.isVisible, "Never show a window or move the user's pointer")
  }

  private func enter(_ row: RadiusNativeTabRowView, window: HoverWindow) throws -> NSEvent {
    window.pointer = row.convert(.init(x: 50, y: row.bounds.midY), to: nil)
    let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered,
      location: window.pointer, modifierFlags: [], timestamp: 1,
      windowNumber: window.windowNumber, context: nil, eventNumber: 1,
      trackingNumber: 0, userData: nil))
    row.mouseEntered(with: event)
    return event
  }

  private func closeVisible(_ row: RadiusNativeTabRowView) -> Bool {
    guard let button = row.subviews.compactMap({ $0 as? RadiusNativeTabChromeButton }).first else { return false }
    return !button.isHidden && button.alphaValue > 0.5
  }

  func testEnteringAnotherRowWithoutAnExitClearsThePreviousHover() throws {
    try withShell { _, window, _, _, rows, intents in
      let staleEvent = try enter(rows[1], window: window)
      _ = try enter(rows[2], window: window)
      XCTAssertFalse(closeVisible(rows[1]))
      XCTAssertTrue(closeVisible(rows[2]))
      rows[1].mouseEntered(with: staleEvent)
      XCTAssertFalse(closeVisible(rows[1]), "Queued tracking events must use the live pointer")
      XCTAssertTrue(closeVisible(rows[2]))
      XCTAssertFalse(intents().contains { $0["action"] as? String == "activate-tab" })
    }
  }

  func testScrollingWithAStationaryPointerTransfersHoverToExactlyOneVisibleRow() throws {
    try withShell { _, window, _, scroll, rows, _ in
      _ = try enter(rows[2], window: window)
      let pointer = window.pointer
      for offset in [38.0, 76, 190, 380, 760, 380, 38, 0] {
        scroll.contentView.scroll(to: .init(x: 0, y: offset))
        scroll.reflectScrolledClipView(scroll.contentView)
        let expected = rows.filter {
          $0.visiblePointerHitRect.contains($0.convert(pointer, from: nil))
        }
        let hovered = rows.filter { closeVisible($0) }
        XCTAssertEqual(hovered.map(\.item.id), expected.map(\.item.id), "Scroll offset \(offset)")
        XCTAssertLessThanOrEqual(hovered.count, 1)
        XCTAssertEqual(window.pointer, pointer)
      }
    }
  }

  func testWindowDeactivationClearsPointerHoverWithoutChangingSelection() throws {
    try withShell { _, window, _, _, rows, _ in
      _ = try enter(rows[2], window: window)
      window.reportsKey = false
      NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: window)
      XCTAssertFalse(closeVisible(rows[2]))
      XCTAssertTrue(rows[0].item.active)
      XCTAssertFalse(rows[2].item.active)
    }
  }

  func testTrackingAreasIncludeOnlyHalfTheSpacingAndStayClippedToTheViewport() throws {
    try withShell { _, _, _, scroll, rows, _ in
      for offset in [0.0, 100, 500] {
        scroll.contentView.scroll(to: .init(x: 0, y: offset))
        for row in rows {
          row.updateTrackingAreas()
          let area = try XCTUnwrap(row.trackingAreas.first { $0.owner as AnyObject? === row })
          XCTAssertFalse(area.options.contains(.inVisibleRect))
          let expected = row.visiblePointerHitRect
          XCTAssertEqual(area.rect, expected.isEmpty ? .zero : expected)
          XCTAssertLessThanOrEqual(area.rect.height, row.bounds.height + row.metrics.rowSpacing)
        }
      }
    }
  }

  private func move(_ point: CGPoint, controller: RadiusNativeBrowserShellController,
    window: HoverWindow) throws {
    window.pointer = point
    let event = try XCTUnwrap(NSEvent.mouseEvent(with: .mouseMoved, location: point,
      modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
      eventNumber: 1, clickCount: 0, pressure: 0))
    XCTAssertTrue(controller.handleSidebarOverlayEvent(event) === event)
  }

  func testCloseChildExitReconcilesImmediatelyWithoutAnotherRowUpdate() throws {
    for reducedMotion in [false, true] {
      try withShell { controller, window, _, _, rows, intents in
        controller.debugSetReducedMotion(reducedMotion)
        let row = rows[1]
        try move(row.convert(.init(x: 50, y: row.bounds.midY), to: nil), controller: controller, window: window)
        let close = try XCTUnwrap(row.subviews.compactMap { $0 as? RadiusNativeTabChromeButton }.first)
        try move(close.convert(.init(x: close.bounds.midX, y: close.bounds.midY), to: nil), controller: controller, window: window)
        XCTAssertTrue(close.isPointerHovered)
        XCTAssertTrue(closeVisible(row))
        for _ in 0..<2 {
          try move(.init(x: 700, y: 300), controller: controller, window: window)
          XCTAssertFalse(row.debugIsPointerHovered)
          XCTAssertFalse(close.isPointerHovered)
          XCTAssertFalse(close.isKeyboardFocused)
          XCTAssertFalse(window.firstResponder === row)
          XCTAssertFalse(closeVisible(row), "Child exit must repaint Close after parent hover has already cleared")
        }
        XCTAssertTrue(rows[0].item.active); XCTAssertFalse(row.item.active)
        XCTAssertFalse(intents().contains { $0["action"] as? String == "activate-tab" })
      }
    }
  }

  func testCloseChildExitPreservesKeyboardFocusAndStreamingArtwork() throws {
    try withShell { controller, window, _, _, rows, _ in
      let row = rows[1]
      XCTAssertTrue(window.makeFirstResponder(row))
      let close = try XCTUnwrap(row.subviews.compactMap { $0 as? RadiusNativeTabChromeButton }.first)
      try move(close.convert(.init(x: close.bounds.midX, y: close.bounds.midY), to: nil), controller: controller, window: window)
      try move(.init(x: 700, y: 300), controller: controller, window: window)
      XCTAssertTrue(closeVisible(row), "Keyboard row focus intentionally keeps Close visible")
      XCTAssertTrue(window.makeFirstResponder(nil))
      RunLoop.current.run(until: Date().addingTimeInterval(0.01))
      try move(close.convert(.init(x: close.bounds.midX, y: close.bounds.midY), to: nil), controller: controller, window: window)
      XCTAssertTrue(window.makeFirstResponder(close))
      try move(.init(x: 700, y: 300), controller: controller, window: window)
      XCTAssertTrue(closeVisible(row), "Keyboard control focus also survives pointer exit")
      XCTAssertTrue(window.makeFirstResponder(nil))
      XCTAssertFalse(closeVisible(row), "Releasing control focus removes the last visibility owner")
      row.tab = .init(tabId: 2, title: row.item.title, faviconStatus: .streaming)
      let activity = try XCTUnwrap(row.subviews.compactMap { $0 as? RadiusNativeChatActivityView }.first)
      XCTAssertTrue(activity.isStreaming); XCTAssertFalse(activity.isHidden)
      try move(close.convert(.init(x: close.bounds.midX, y: close.bounds.midY), to: nil), controller: controller, window: window)
      XCTAssertTrue(activity.isHidden)
      try move(.init(x: 700, y: 300), controller: controller, window: window)
      XCTAssertFalse(activity.isHidden, "Exit returns to streaming dots")
      XCTAssertTrue(window.makeFirstResponder(close)); XCTAssertTrue(activity.isHidden)
      XCTAssertTrue(window.makeFirstResponder(nil)); XCTAssertFalse(activity.isHidden)
      XCTAssertTrue(rows[0].item.active); XCTAssertFalse(row.item.active)
    }
  }

  func testEveryPointBetweenRowsHighlightsAndHitsTheNearestTabImmediately() throws {
    for grouped in [false, true] {
      try withShell(grouped: grouped) { controller, window, canvas, _, rows, intents in
        controller.debugSetReducedMotion(false)
        let first = rows[1], second = rows[2]
        let document = try XCTUnwrap(first.superview)
        let midpoint = (first.frame.maxY + second.frame.minY) / 2
        XCTAssertGreaterThan(second.frame.minY, first.frame.maxY)
        // Exercise both directions, including the exact midpoint and positions
        // which never cross a row's painted bounds or tracking events.
        let positions = stride(from: first.frame.maxY - 1, through: second.frame.minY + 1, by: 0.25)
        for y in Array(positions) + Array(positions).reversed() {
          let expected = y < midpoint ? first : second
          let point = document.convert(.init(x: first.frame.midX, y: y), to: nil)
          try move(point, controller: controller, window: window)
          XCTAssertEqual(rows.filter(\.debugIsPointerHovered).map(\.item.id), [expected.item.id])
          XCTAssertEqual(expected.debugBackgroundOpacity, 1, "Hover must not wait for an opacity animation")
          XCTAssertTrue(canvas.hitTest(canvas.convert(point, from: nil)) === expected)
        }
        let point = document.convert(.init(x: first.frame.midX, y: midpoint + 0.5), to: nil)
        try move(point, controller: controller, window: window)
        let target = try XCTUnwrap(canvas.hitTest(canvas.convert(point, from: nil)))
        let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: point,
          modifierFlags: [], timestamp: 2, windowNumber: window.windowNumber, context: nil,
          eventNumber: 2, clickCount: 1, pressure: 1))
        target.mouseDown(with: down)
        XCTAssertEqual(intents().last?["action"] as? String, "activate-tab")
        XCTAssertEqual(intents().last?["tabId"] as? Int, 3)
        XCTAssertEqual(second.debugBackgroundOpacity, 1, "Keep hover paint while activation is pending")
        XCTAssertEqual(controller.state.activeTabId, 1, "Selection remains native-authoritative")
      }
    }
  }

  func testPinnedTileGapsHaveExactlyOneHoverAndClickTarget() throws {
    try withShell(pinnedCount: 8) { controller, window, canvas, _, rows, _ in
      let pinned = rows.filter { $0.item.kind == .pinnedTab }
      let first = pinned[0]
      let right = pinned[1]
      let below = try XCTUnwrap(pinned.first { $0.frame.minY > first.frame.minY })
      let parent = try XCTUnwrap(first.superview)
      for (a, b, horizontal) in [(first, right, true), (first, below, false)] {
        let start = horizontal ? a.frame.maxX : a.frame.maxY
        let end = horizontal ? b.frame.minX : b.frame.minY
        let midpoint = (start + end) / 2
        for position in stride(from: start, through: end, by: 0.25) {
          let local = horizontal ? CGPoint(x: position, y: a.frame.midY)
            : CGPoint(x: a.frame.midX, y: position)
          let point = parent.convert(local, to: nil)
          let expected = position < midpoint ? a : b
          try move(point, controller: controller, window: window)
          XCTAssertEqual(rows.filter(\.debugIsPointerHovered).map(\.item.id), [expected.item.id])
          XCTAssertTrue(canvas.hitTest(canvas.convert(point, from: nil)) === expected)
        }
      }
    }
  }

  func testGapHoverRespectsOverlaysAndDoesNotExtendIntoPageOrBlankSidebar() throws {
    try withShell { controller, window, canvas, _, rows, _ in
      let row = rows[1]
      let gapPoint = row.convert(.init(x: row.bounds.midX, y: row.bounds.maxY + 1), to: nil)
      try move(gapPoint, controller: controller, window: window)
      XCTAssertTrue(row.debugIsPointerHovered)
      let canvasPoint = canvas.convert(gapPoint, from: nil)
      let overlay = NSView(frame: .init(x: canvasPoint.x - 4, y: canvasPoint.y - 4, width: 8, height: 8))
      canvas.addSubview(overlay, positioned: .above, relativeTo: nil)
      try move(gapPoint, controller: controller, window: window)
      XCTAssertFalse(rows.contains(where: \.debugIsPointerHovered))
      overlay.removeFromSuperview()
      for point in [canvas.convert(.init(x: 700, y: 300), to: nil),
        row.convert(.init(x: -5, y: row.bounds.midY), to: nil)] {
        try move(point, controller: controller, window: window)
        XCTAssertFalse(rows.contains(where: \.debugIsPointerHovered))
      }
    }
  }

  func testSelectionSnapsForExternalUpdatesAndClicksOnNormalAndPinnedTabs() throws {
    for pinnedCount in [0, 6] {
      for dark in [false, true] {
        for reducedMotion in [false, true] {
          try withShell(pinnedCount: pinnedCount) {
            controller, window, _, _, rows, _ in
            controller.debugSetReducedMotion(reducedMotion)
            controller.update(state: state(shellId: controller.state.shellId,
              pinnedCount: pinnedCount, dark: dark, revision: 1), animated: false)
            let row = rows[1]
            try move(row.convert(.init(x: row.bounds.midX, y: row.bounds.midY), to: nil),
              controller: controller, window: window)
            let hover = try XCTUnwrap(row.debugBackgroundFillColors)
            XCTAssertTrue(hover.allSatisfy { $0.alpha > 0 })
            controller.update(state: state(shellId: controller.state.shellId,
              pinnedCount: pinnedCount, active: 2, dark: dark, revision: 2), animated: true)
            XCTAssertEqual(row.isAccessibilitySelected(), true)
            let sidebar = try XCTUnwrap(row.superview)
            let surface = try XCTUnwrap(descendants(sidebar).first {
              $0.identifier?.rawValue == (pinnedCount == 0
                ? "radius.tab.selection-glide.document" : "radius.tab.selection-glide.pinned")
            })
            let parent = try XCTUnwrap(surface.superview)
            XCTAssertEqual(surface.frame, row.selectionFrame(in: parent))
            XCTAssertEqual(row.debugBackgroundFillColors, hover)
            let next = rows[2]
            try move(next.convert(.init(x: next.bounds.midX, y: next.bounds.midY), to: nil),
              controller: controller, window: window)
            let nextHover = next.debugBackgroundFillColors
            let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: window.pointer,
              modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
              eventNumber: 1, clickCount: 1, pressure: 1))
            next.mouseDown(with: down)
            controller.update(state: state(shellId: controller.state.shellId,
              pinnedCount: pinnedCount, active: 3, dark: dark, revision: 3), animated: true)
            XCTAssertEqual(surface.frame, next.selectionFrame(in: parent))
            XCTAssertEqual(next.debugBackgroundFillColors, nextHover)
            XCTAssertNil(row.debugBackgroundFillColors)
          }
        }
      }
    }
  }

  func testLiveGapHoverAndClickSelectionStayPainted() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let text = environment["CODEX_VIRTUAL_DISPLAY_ID"], let displayID = UInt32(text),
      let output = environment["RADIUS_SIDEBAR_GAP_ARTIFACTS"] else {
      throw XCTSkip("Requires an owned virtual display and output directory")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier
    try withShell { controller, window, canvas, _, rows, _ in
      window.setFrameOrigin(.init(x: screen.frame.minX + 80, y: screen.frame.minY + 80))
      XCTAssertTrue(screen.frame.contains(window.frame))
      window.orderFront(nil)
      defer { window.orderOut(nil) }
      controller.debugSetReducedMotion(false)
      let row = rows[2]
      let captureRect = CGRect(x: 0, y: 0, width: 350, height: canvas.bounds.height)
      try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
      @discardableResult @MainActor func capture(_ name: String) throws -> NSBitmapImageRep {
        canvas.layoutSubtreeIfNeeded()
        canvas.displayIfNeeded()
        CATransaction.flush()
        RunLoop.current.run(until: Date().addingTimeInterval(0.03))
        // NSView's cacheDisplay misses sibling CALayer z-order. Capture the
        // actual compositor so shadow-over-fill regressions are visible.
        let temporary = URL(fileURLWithPath: output).appendingPathComponent("window.png")
        defer { try? FileManager.default.removeItem(at: temporary) }
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-x", "-o", "-l", String(window.windowNumber), temporary.path]
        try capture.run(); capture.waitUntilExit()
        XCTAssertEqual(capture.terminationStatus, 0)
        let image = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: temporary))?.cgImage)
        let scale = CGFloat(image.width) / canvas.bounds.width
        let cropped = try XCTUnwrap(image.cropping(to: .init(x: captureRect.minX * scale,
          y: captureRect.minY * scale, width: captureRect.width * scale, height: captureRect.height * scale)))
        let bitmap = NSBitmapImageRep(cgImage: cropped)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
          URL(fileURLWithPath: output).appendingPathComponent(name + ".png"))
        return bitmap
      }
      for (index, dark) in [false, true].enumerated() {
        let theme = dark ? "dark" : "light"
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        controller.update(state: state(shellId: controller.state.shellId,
          dark: dark, revision: index * 2 + 1), animated: false)
        let point = row.convert(.init(x: row.bounds.midX, y: -0.5), to: nil)
        try move(point, controller: controller, window: window)
        XCTAssertEqual(rows.filter(\.debugIsPointerHovered).map(\.item.id), [row.item.id])
        XCTAssertEqual(row.debugBackgroundOpacity, 1)
        let hoverFill = row.debugBackgroundFillColors
        try capture("\(theme)-gap-hover")
        let target = try XCTUnwrap(canvas.hitTest(canvas.convert(point, from: nil)))
        XCTAssertTrue(target === row)
        let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: point,
          modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
          eventNumber: 1, clickCount: 1, pressure: 1))
        target.mouseDown(with: down)
        XCTAssertEqual(controller.state.activeTabId, 1)
        XCTAssertEqual(row.debugBackgroundOpacity, 1)
        try capture("\(theme)-click-pending")
        controller.update(state: state(shellId: controller.state.shellId,
          active: 3, dark: dark, revision: index * 2 + 2), animated: true)
        let selection = try XCTUnwrap(descendants(canvas).first {
          $0.identifier?.rawValue == "radius.tab.selection-glide.document"
        })
        XCTAssertFalse(selection.isHidden)
        XCTAssertEqual(selection.alphaValue, 1)
        XCTAssertEqual(selection.frame, row.selectionFrame(in: try XCTUnwrap(selection.superview)))
        XCTAssertEqual(row.debugBackgroundFillColors, hoverFill)
        try capture("\(theme)-selected")
        let up = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseUp, location: point,
          modifierFlags: [], timestamp: 2, windowNumber: window.windowNumber, context: nil,
          eventNumber: 2, clickCount: 1, pressure: 0))
        target.mouseUp(with: up)
      }
      XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, frontmost)
    }
  }

  func testScrollingWhilePointerIsInPageClearsHoverAndPreservesGlassSelection() throws {
    try withShell { _, window, canvas, scroll, rows, _ in
      _ = try enter(rows[2], window: window)
      window.pointer = canvas.convert(.init(x: 700, y: 300), to: nil)
      scroll.contentView.scroll(to: .init(x: 0, y: 80))
      XCTAssertTrue(rows.allSatisfy { !closeVisible($0) })
      XCTAssertTrue(rows[0].isAccessibilitySelected())
      let selection = try XCTUnwrap(descendants(canvas).first {
        $0.identifier?.rawValue == "radius.tab.selection-glide.document"
      })
      XCTAssertEqual(selection.alphaValue, 1)
      XCTAssertEqual(selection.frame, rows[0].frame)
    }
  }

  func testOverlayHitsAndLateExitCannotLeaveAnOldRowHovered() throws {
    try withShell { _, window, canvas, _, rows, _ in
      let stale = try enter(rows[1], window: window)
      _ = try enter(rows[2], window: window)
      rows[1].mouseExited(with: stale)
      XCTAssertTrue(closeVisible(rows[2]))
      let overlay = NSView(frame: rows[2].convert(rows[2].bounds, to: canvas))
      canvas.addSubview(overlay, positioned: .above, relativeTo: nil)
      rows[2].updateTrackingAreas()
      XCTAssertFalse(closeVisible(rows[2]))
      overlay.removeFromSuperview()
      rows[2].updateTrackingAreas()
      XCTAssertTrue(closeVisible(rows[2]))
    }
  }

  func testDetachingClearsRowHoverAndCallbacksCannotReviveIt() throws {
    try withShell { controller, window, _, _, rows, _ in
      let event = try enter(rows[2], window: window)
      controller.detach()
      XCTAssertFalse(closeVisible(rows[2]))
      rows[2].mouseEntered(with: event)
      XCTAssertFalse(closeVisible(rows[2]))
    }
  }

  func testPointerHoverDoesNotTakeKeyboardFocusFromAnotherRow() throws {
    try withShell { _, window, _, _, rows, _ in
      _ = try enter(rows[1], window: window)
      XCTAssertTrue(window.makeFirstResponder(rows[1]))
      _ = try enter(rows[2], window: window)
      XCTAssertTrue(window.firstResponder === rows[1])
      XCTAssertEqual(rows[1].debugBackgroundOpacity, 0, "Focus is not retained pointer hover")
      XCTAssertTrue(closeVisible(rows[2]))
      XCTAssertTrue(rows[0].isAccessibilitySelected())
    }
  }

  func testSplitSegmentsShareRowHoverAndClearTheirOwnStaleTarget() throws {
    let window = HoverWindow(contentRect: .init(x: 0, y: 0, width: 340, height: 100),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let row = RadiusNativeTabRowView(item: .init(id: "split", kind: .tab,
      tabIds: [2, 3], groupId: nil, title: "Split", active: false, pinned: false,
      collapsed: false, segments: [2, 3].map {
        .init(id: "cell-\($0)", tabId: $0, title: "Tab \($0)", active: false,
          loading: false, audible: false, muted: false, favicons: [])
      }, frame: .init(x: 5, y: 20, width: 330, height: 34)))
    row.motionConfiguration = row.motionConfiguration.respectingReducedMotion(true)
    window.contentView?.addSubview(row)
    row.layoutSubtreeIfNeeded()
    var events: [String] = []
    row.onHoverSplitSegment = { segment, _, hovered in events.append("\(segment.tabId):\(hovered)") }
    row.onPointerHoverChanged = { [weak row, weak window] in
      row?.reconcilePointerHover(at: window?.mouseLocationOutsideOfEventStream)
    }
    _ = try enter(row, window: window)
    let second = try XCTUnwrap(row.contextMenuSourceView(forTabId: 3))
    window.pointer = second.convert(.init(x: second.bounds.midX, y: second.bounds.midY), to: nil)
    let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered,
      location: window.pointer, modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber,
      context: nil, eventNumber: 1, trackingNumber: 0, userData: nil))
    second.mouseEntered(with: event)
    row.contextMenuSourceView(forTabId: 2)?.mouseExited(with: event)
    XCTAssertEqual(events, ["2:true", "2:false", "3:true"])
    row.reconcilePointerHover(at: nil)
    XCTAssertEqual(events.last, "3:false")
    for segment in [2, 3] {
      let view = try XCTUnwrap(row.contextMenuSourceView(forTabId: segment))
      XCTAssertTrue(view.subviews.compactMap { $0 as? RadiusNativeTabChromeButton }
        .allSatisfy { $0.isHidden || $0.alphaValue < 0.01 })
    }
    XCTAssertFalse(window.isVisible)
  }
}

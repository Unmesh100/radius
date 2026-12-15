import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSidebarHeaderWindowDragTests: XCTestCase {
  private final class DragWindow: NSWindow {
    var reportsVisible = false
    var dragEvents: [NSEvent] = []
    override var isVisible: Bool { reportsVisible }
    var actuallyVisible: Bool { super.isVisible }
    override func performDrag(with event: NSEvent) { dragEvents.append(event) }
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func withShell(width: Double = 290, inset: Bool = false, dark: Bool = false,
    empty: Bool = false,
    _ body: (RadiusNativeBrowserShellController, DragWindow, NSView,
      RadiusNativeShellMaterialView, RadiusNativeNavigationControlsView, () -> [[String: Any]]) throws -> Void
  ) throws {
    _ = NSApplication.shared
    let window = DragWindow(contentRect: .init(x: 0, y: 0, width: 1100, height: 720),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = try XCTUnwrap(window.contentView)
    let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
    let suite = "SidebarHeaderWindowDrag.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    let state = RadiusNativeBrowserShellState(shellId: suite, dark: dark,
      activeTabId: empty ? nil : 11, sidebarWidth: width,
      singlePaneLayout: .init(enabled: !empty, targetWebContentsId: empty ? nil : 11),
      tabs: empty ? [] : [.init(tabId: 11, title: "Page", url: "https://page.test", active: true,
        canGoBack: true, canGoForward: true)],
      splitLayout: empty ? .init() : .init(slots: [.init(id: "slot", root:
        .leaf(id: "cell", tabId: 11))], activeSlotId: "slot", focusedCellId: "cell"))
    var intents: [[String: Any]] = []
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    if inset {
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
    }
    canvas.layoutSubtreeIfNeeded()
    let sidebar = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeShellMaterialView }.first)
    let navigation = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeNavigationControlsView }
      .first { $0.sidebarLayout })
    window.reportsVisible = true
    defer {
      window.reportsVisible = false
      controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite)
    }
    try body(controller, window, canvas, sidebar, navigation, { intents })
    XCTAssertFalse(window.actuallyVisible, "Fixture must not show a window or enter a WindowServer drag loop")
  }

  private func event(in view: NSView, at point: CGPoint? = nil,
    type: NSEvent.EventType = .leftMouseDown, flags: NSEvent.ModifierFlags = [],
    windowNumber: Int? = nil) throws -> NSEvent {
    try XCTUnwrap(NSEvent.mouseEvent(with: type,
      location: view.convert(point ?? .init(x: view.bounds.midX, y: view.bounds.midY), to: nil),
      modifierFlags: flags, timestamp: 1, windowNumber: windowNumber ?? view.window!.windowNumber,
      context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
  }

  private func hit(_ canvas: NSView, event: NSEvent) -> NSView? {
    canvas.hitTest(canvas.superview.map { $0.convert(event.locationInWindow, from: nil) }
      ?? canvas.convert(event.locationInWindow, from: nil))
  }

  private func gapPoint(_ navigation: RadiusNativeNavigationControlsView) throws -> CGPoint {
    let toggle = try XCTUnwrap(navigation.subviews.first {
      $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
    })
    let reload = try XCTUnwrap(navigation.subviews.first {
      $0.accessibilityIdentifier() == "radius.toolbar.reload"
    })
    XCTAssertGreaterThan(toggle.frame.minX, reload.frame.maxX)
    return CGPoint(x: (reload.frame.maxX + toggle.frame.minX) / 2, y: navigation.bounds.midY)
  }

  func testEmptyNavigationSpaceHandsOriginalPressToSidebarWindowDrag() throws {
    for width in [220.0, 290, 360] {
      for inset in [false, true] {
        for dark in [false, true] {
          for empty in [false, true] {
            try withShell(width: width, inset: inset, dark: dark, empty: empty) {
              _, window, canvas, sidebar, navigation, intents in
              let gap = try gapPoint(navigation)
              let frames = navigation.subviews.map(\.frame)
              let windowFrame = window.frame
              let intentCount = intents().count
              for y: CGFloat in [1, navigation.bounds.midY, navigation.bounds.maxY - 1] {
                let down = try event(in: navigation, at: CGPoint(x: gap.x, y: y))
                let receiver = hit(canvas, event: down)
                XCTAssertTrue(receiver === sidebar, "Empty navigation space must pass through to the draggable sidebar")
                let count = window.dragEvents.count
                receiver?.mouseDown(with: down)
                XCTAssertEqual(window.dragEvents.count, count + 1)
                XCTAssertTrue(window.dragEvents.last === down)
              }
              XCTAssertEqual(navigation.subviews.map(\.frame), frames)
              XCTAssertEqual(window.frame, windowFrame, "AppKit, not custom frame updates, owns movement")
              XCTAssertEqual(intents().count, intentCount, "Dragging background must not navigate or change tabs")
            }
          }
        }
      }
    }
  }

  func testNavigationButtonsRetainHitsAndActionsIncludingDisabledButtons() throws {
    for inset in [false, true] {
      try withShell(inset: inset) { _, window, canvas, sidebar, navigation, intents in
        let actions = [("navigate-back", "navigate-back"), ("navigate-forward", "navigate-forward"),
          ("reload", "reload-active-tab"), ("toggle-sidebar", "set-sidebar-collapsed")]
        for (identifier, action) in actions {
          let button = try XCTUnwrap(navigation.subviews.first {
            $0.accessibilityIdentifier() == "radius.toolbar.\(identifier)"
          } as? NSButton)
          let down = try event(in: button)
          XCTAssertTrue(hit(canvas, event: down) === button)
          sidebar.mouseDown(with: down) // Forwarded control presses must fail the background-hit gate.
          XCTAssertTrue(window.dragEvents.isEmpty)
          let count = intents().count
          button.performClick(nil)
          XCTAssertEqual(intents().count, count + 1)
          XCTAssertEqual(intents().last?["action"] as? String, action)
        }
      }
      try withShell(inset: inset, empty: true) { _, window, canvas, sidebar, navigation, _ in
        for identifier in ["navigate-back", "navigate-forward", "reload"] {
          let button = try XCTUnwrap(navigation.subviews.first {
            $0.accessibilityIdentifier() == "radius.toolbar.\(identifier)"
          } as? NSButton)
          XCTAssertFalse(button.isEnabled)
          let down = try event(in: button)
          XCTAssertTrue(hit(canvas, event: down) === button)
          sidebar.mouseDown(with: down)
        }
        XCTAssertTrue(window.dragEvents.isEmpty, "Disabled controls are not draggable background")
      }
    }
  }

  func testAddressAndOverlayHitsNeverFallThroughToWindowDragging() throws {
    try withShell { _, window, canvas, sidebar, navigation, _ in
      let address = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.toolbar.address"
      })
      let addressDown = try event(in: address, at: .init(x: 20, y: address.bounds.midY))
      XCTAssertFalse(hit(canvas, event: addressDown) === sidebar)
      sidebar.mouseDown(with: addressDown)
      let down = try event(in: navigation, at: gapPoint(navigation))
      let overlay = NSView(frame: navigation.convert(navigation.bounds, to: canvas))
      canvas.addSubview(overlay, positioned: .above, relativeTo: nil)
      XCTAssertTrue(hit(canvas, event: down) === overlay)
      sidebar.mouseDown(with: down)
      XCTAssertTrue(window.dragEvents.isEmpty)
      overlay.removeFromSuperview()
      let receiver = hit(canvas, event: down)
      receiver?.mouseDown(with: down)
      XCTAssertTrue(window.dragEvents.last === down)
    }
  }

  func testExistingDragSafetyGateStillRejectsUnavailableAndNonPrimaryEvents() throws {
    try withShell { controller, window, canvas, sidebar, navigation, _ in
      let gap = try gapPoint(navigation)
      let down = try event(in: navigation, at: gap)
      for type in [NSEvent.EventType.rightMouseDown, .leftMouseDragged, .leftMouseUp] {
        sidebar.mouseDown(with: try event(in: navigation, at: gap, type: type))
      }
      sidebar.mouseDown(with: try event(in: navigation, at: gap, flags: [.control]))
      window.reportsVisible = false; sidebar.mouseDown(with: down); window.reportsVisible = true
      window.isMovable = false; sidebar.mouseDown(with: down); window.isMovable = true
      // The controller owns sidebar alpha and restores it on presentation
      // callbacks. Hide an ancestor without invoking that reconciliation.
      canvas.alphaValue = 0
      XCTAssertEqual(canvas.alphaValue, 0)
      sidebar.mouseDown(with: down)
      canvas.alphaValue = 1
      XCTAssertTrue(window.dragEvents.isEmpty)
      let receiver = hit(canvas, event: down)
      XCTAssertTrue(receiver?.acceptsFirstMouse(for: down) == true)
      XCTAssertTrue(receiver?.shouldDelayWindowOrdering(for: down) == true)
      receiver?.mouseDown(with: down)
      XCTAssertTrue(window.dragEvents.last === down)
      controller.detach()
      sidebar.mouseDown(with: down)
      XCTAssertEqual(window.dragEvents.count, 1)
    }
  }

  func testNonSidebarNavigationContainerRetainsItsExistingHitBehavior() {
    let navigation = RadiusNativeNavigationControlsView(frame: .init(x: 0, y: 0, width: 200, height: 28))
    navigation.layoutSubtreeIfNeeded()
    let point = CGPoint(x: 31, y: 14) // Ordinary six-point gap between controls.
    XCTAssertTrue(navigation.hitTest(point) === navigation)
  }
}

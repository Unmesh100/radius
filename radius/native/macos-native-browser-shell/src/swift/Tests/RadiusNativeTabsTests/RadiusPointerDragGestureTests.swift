import AppKit
import XCTest

@testable import RadiusNativeTabs

final class RadiusPointerDragGestureTests: XCTestCase {
  @MainActor
  private func isolatedWindow() throws -> NSPanel {
    _ = NSApplication.shared
    guard let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Presented drag dispatch requires an owned virtual display")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let frame = CGRect(x: screen.frame.minX + 40, y: screen.frame.minY + 40, width: 900, height: 700)
    _ = try XCTUnwrap(screen.frame.contains(frame) ? screen : nil, "Drag window must fit on the leased display")
    let window = NSPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.hidesOnDeactivate = false
    return window
  }

  @MainActor
  private func waitUntil(
    timeout: TimeInterval,
    pollInterval: TimeInterval = 0.005,
    _ condition: () -> Bool
  ) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    repeat {
      if condition() { return true }
      RunLoop.main.run(until: min(deadline, Date().addingTimeInterval(pollInterval)))
    } while Date() < deadline
    return condition()
  }

  private func descendants<T: NSView>(of type: T.Type, in root: NSView) -> [T] {
    root.subviews.flatMap { view -> [T] in
      let match = (view as? T).map { [$0] } ?? []
      return match + descendants(of: type, in: view)
    }
  }

  private func mouseEvent(
    _ type: NSEvent.EventType,
    location: CGPoint,
    clickCount: Int = 1,
    windowNumber: Int = 0
  ) -> NSEvent {
    NSEvent.mouseEvent(
      with: type,
      location: location,
      modifierFlags: [],
      timestamp: 0,
      windowNumber: windowNumber,
      context: nil,
      eventNumber: 0,
      clickCount: clickCount,
      pressure: type == .leftMouseUp ? 0 : 1
    )!
  }

  func testGestureActivatesOnceAndPreservesOriginalPressPoint() {
    var gesture = RadiusPointerDragGesture(activationDistance: 6)
    gesture.begin(at: CGPoint(x: 10, y: 10))

    XCTAssertEqual(gesture.update(to: CGPoint(x: 14, y: 10)), .none)
    XCTAssertEqual(
      gesture.update(to: CGPoint(x: 17, y: 10)),
      .began(origin: CGPoint(x: 10, y: 10), location: CGPoint(x: 17, y: 10))
    )
    XCTAssertEqual(
      gesture.update(to: CGPoint(x: 20, y: 14)),
      .changed(location: CGPoint(x: 20, y: 14))
    )
    XCTAssertEqual(
      gesture.end(at: CGPoint(x: 22, y: 16)),
      .drag(origin: CGPoint(x: 10, y: 10), location: CGPoint(x: 22, y: 16))
    )
  }

  func testGestureReportsClickBelowThreshold() {
    var gesture = RadiusPointerDragGesture(activationDistance: 6)
    gesture.begin(at: CGPoint(x: 20, y: 30))
    XCTAssertEqual(gesture.update(to: CGPoint(x: 23, y: 32)), .none)
    XCTAssertEqual(
      gesture.end(at: CGPoint(x: 23, y: 32)),
      .click(location: CGPoint(x: 23, y: 32))
    )
  }

  func testVerticalGestureIgnoresHorizontalTravel() {
    var gesture = RadiusPointerDragGesture(
      activationDistance: 6,
      activationAxis: .vertical
    )
    gesture.begin(at: CGPoint(x: 10, y: 10))

    XCTAssertEqual(gesture.update(to: CGPoint(x: 40, y: 12)), .none)
    XCTAssertEqual(
      gesture.update(to: CGPoint(x: 40, y: 17)),
      .began(origin: CGPoint(x: 10, y: 10), location: CGPoint(x: 40, y: 17))
    )
  }

  func testGestureCancellationCannotCommitClickOrDrag() {
    var gesture = RadiusPointerDragGesture(activationDistance: 3)
    gesture.begin(at: CGPoint(x: 4, y: 4))
    gesture.cancel()
    XCTAssertEqual(gesture.update(to: CGPoint(x: 40, y: 40)), .none)
    XCTAssertEqual(gesture.end(at: CGPoint(x: 40, y: 40)), .cancelled)
  }

  @MainActor
  func testInteractiveViewOptsOutOfWindowDraggingAndAcceptsFirstMouse() {
    let view = RadiusNativeInteractiveView(frame: .zero)
    XCTAssertFalse(view.mouseDownCanMoveWindow)
    XCTAssertTrue(view.acceptsFirstMouse(for: nil))
  }

  @MainActor
  func testTabRowRoutesThresholdCrossingThroughBeginDragAndEndDrag() {
    let item = RadiusTabPresentationItem(
      id: "slot:tab:1",
      kind: .tab,
      tabIds: [1],
      groupId: nil,
      title: "One",
      active: false,
      pinned: false,
      collapsed: false,
      frame: CGRect(x: 8, y: 8, width: 210, height: 34)
    )
    let row = RadiusNativeTabRowView(item: item)
    var callbacks: [String] = []
    row.onBeginDrag = { _, point in callbacks.append("begin:\(Int(point.x)),\(Int(point.y))") }
    row.onDrag = { _, point in callbacks.append("drag:\(Int(point.x)),\(Int(point.y))") }
    row.onEndDrag = { _, point in callbacks.append("end:\(Int(point.x)),\(Int(point.y))") }
    row.onActivate = { _ in callbacks.append("activate") }

    row.mouseDown(with: mouseEvent(.leftMouseDown, location: CGPoint(x: 20, y: 17)))
    row.mouseDragged(with: mouseEvent(.leftMouseDragged, location: CGPoint(x: 23, y: 20)))
    row.mouseDragged(with: mouseEvent(.leftMouseDragged, location: CGPoint(x: 28, y: 25)))
    row.mouseUp(with: mouseEvent(.leftMouseUp, location: CGPoint(x: 32, y: 30)))

    XCTAssertEqual(callbacks, ["activate", "begin:20,17", "drag:28,25", "end:32,30"])
  }

  @MainActor
  func testTabRowClickDoesNotEmitDragCallbacks() {
    let item = RadiusTabPresentationItem(
      id: "slot:tab:1",
      kind: .tab,
      tabIds: [1],
      groupId: nil,
      title: "One",
      active: true,
      pinned: false,
      collapsed: false,
      frame: CGRect(x: 8, y: 8, width: 210, height: 34)
    )
    let row = RadiusNativeTabRowView(item: item)
    var dragCount = 0
    var activationCount = 0
    row.onBeginDrag = { _, _ in dragCount += 1 }
    row.onDrag = { _, _ in dragCount += 1 }
    row.onEndDrag = { _, _ in dragCount += 1 }
    row.onActivate = { _ in activationCount += 1 }

    row.mouseDown(with: mouseEvent(.leftMouseDown, location: CGPoint(x: 20, y: 17)))
    row.mouseDragged(with: mouseEvent(.leftMouseDragged, location: CGPoint(x: 23, y: 18)))
    row.mouseUp(with: mouseEvent(.leftMouseUp, location: CGPoint(x: 23, y: 18)))

    XCTAssertEqual(dragCount, 0)
    XCTAssertEqual(activationCount, 1)
  }

  @MainActor
  func testRejectedNativeCommandClearsPendingStateAndExposesFailure() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(
      revision: 7,
      shellId: "command-result-controller",
      activeTabId: 1,
      tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { intents.append($0) }
    )
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let row = try XCTUnwrap(
      descendants(of: RadiusNativeTabRowView.self, in: try XCTUnwrap(window.contentView)).first
    )
    row.mouseDown(with: mouseEvent(.leftMouseDown, location: CGPoint(x: 20, y: 17)))
    let intent = try XCTUnwrap(intents.last)
    let commandId = try XCTUnwrap(intent["commandId"] as? String)
    XCTAssertEqual(controller.debugPendingCommandCount, 1)

    XCTAssertTrue(
      controller.acknowledge(
        commandResult: RadiusNativeShellCommandResult(
          shellId: state.shellId,
          commandId: commandId,
          sourceRevision: state.revision,
          sourceNativeRevision: state.nativeRevision,
          sourceNativeLayoutRevision: state.nativeLayoutRevision,
          status: .rejected,
          acceptedRevision: nil,
          acceptedLayoutRevision: nil,
          message: "The tab no longer exists."
        )))
    XCTAssertEqual(controller.debugPendingCommandCount, 0)
    XCTAssertNotNil(controller.debugCommandFailureMessage)
    controller.detach()
  }

  @MainActor
  func testControllerUsesASeparateGhostAndKeepsTheSourceSlotStable() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let state = RadiusNativeBrowserShellState(
      shellId: "drag-ghost",
      activeTabId: 1,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One", active: true),
        RadiusNativeTab(tabId: 2, title: "Two"),
      ]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { _ in }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let rows = descendants(of: RadiusNativeTabRowView.self, in: try XCTUnwrap(window.contentView))
    let source = try XCTUnwrap(rows.first(where: { $0.item.tabIds == [1] }))
    let sibling = try XCTUnwrap(rows.first(where: { $0.item.tabIds == [2] }))
    let sourceFrame = source.frame
    let siblingFrame = sibling.frame
    let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
    let drag = CGPoint(x: press.x, y: press.y - 42)

    source.mouseDown(with: mouseEvent(.leftMouseDown, location: press))
    source.mouseDragged(with: mouseEvent(.leftMouseDragged, location: drag))

    let draggingRows = descendants(
      of: RadiusNativeTabRowView.self,
      in: try XCTUnwrap(window.contentView)
    )
    // Two projected rows, the ghost, and the retained (hidden) event receiver.
    XCTAssertEqual(draggingRows.count, 4)
    XCTAssertEqual(source.frame, sourceFrame)
    XCTAssertEqual(source.layer?.opacity, 0)
    XCTAssertNotEqual(sibling.frame, siblingFrame)

    source.mouseUp(with: mouseEvent(.leftMouseUp, location: press))

    XCTAssertEqual(
      descendants(of: RadiusNativeTabRowView.self, in: try XCTUnwrap(window.contentView)).count,
      2
    )
    XCTAssertNil(source.superview)
    let settledRows = descendants(of: RadiusNativeTabRowView.self, in: try XCTUnwrap(window.contentView))
    XCTAssertTrue(settledRows.allSatisfy { $0.layer?.opacity == 1 })
    controller.detach()
  }

  @MainActor
  func testWindowDispatchDeliversDragToAttachedNativeTabRow() throws {
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = try isolatedWindow()
    defer {
      window.close()
      XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
    }
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let state = RadiusNativeBrowserShellState(
      shellId: "window-dispatch-drag",
      activeTabId: 1,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One", active: true),
        RadiusNativeTab(tabId: 2, title: "Two"),
      ]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { _ in }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer {
      controller.detach()
      window.orderOut(nil)
    }
    window.orderFront(nil)
    window.contentView?.layoutSubtreeIfNeeded()

    let contentView = try XCTUnwrap(window.contentView)
    let rows = descendants(of: RadiusNativeTabRowView.self, in: contentView)
    let source = try XCTUnwrap(rows.first(where: { $0.item.tabIds == [1] }))
    let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
    let drag = CGPoint(x: press.x, y: press.y - 42)
    let pointInContent = contentView.convert(press, from: nil)
    let hitView = contentView.hitTest(pointInContent)
    XCTAssertTrue(
      hitView === source,
      "Expected row hit; got \(String(describing: hitView.map { String(describing: type(of: $0)) })) "
        + "press=\(press) pointInContent=\(pointInContent) sourceFrame=\(source.frame) "
        + "sourceSuperview=\(String(describing: source.superview.map { String(describing: type(of: $0)) }))"
    )

    window.sendEvent(
      mouseEvent(
        .leftMouseDown,
        location: press,
        windowNumber: window.windowNumber
      ))
    window.sendEvent(
      mouseEvent(
        .leftMouseDragged,
        location: drag,
        windowNumber: window.windowNumber
      ))

    // Two projections, one ghost, and the retained hidden event receiver.
    XCTAssertEqual(descendants(of: RadiusNativeTabRowView.self, in: contentView).count, 4)
    XCTAssertEqual(source.layer?.opacity, 0)

    window.sendEvent(
      mouseEvent(
        .leftMouseUp,
        location: drag,
        windowNumber: window.windowNumber
      ))
    XCTAssertEqual(descendants(of: RadiusNativeTabRowView.self, in: contentView).count, 2)
    controller.detach()
    window.orderOut(nil)
  }

  @MainActor
  func testNativeSidebarExposesStableOrderedAccessibilityTabIdentities() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "accessibility-tab-identities",
        activeTabId: 1,
        tabs: [
          RadiusNativeTab(tabId: 1, title: "One", active: true),
          RadiusNativeTab(tabId: 2, title: "Two"),
          RadiusNativeTab(tabId: 3, title: "Three"),
        ]
      ),
      intentHandler: { _ in }
    )
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let contentView = try XCTUnwrap(window.contentView)
    let identified = descendants(of: NSView.self, in: contentView).reduce(into: [String: NSView]()) {
      result, view in
      let identifier = view.accessibilityIdentifier()
      if !identifier.isEmpty {
        result[identifier] = view
      }
    }
    XCTAssertEqual(identified["radius.native-shell.root"]?.accessibilityRole(), .group)
    XCTAssertEqual(identified["radius.native-shell.sidebar"]?.accessibilityRole(), .group)
    let tabList = try XCTUnwrap(identified["radius.native-shell.tab-list"])
    XCTAssertEqual(tabList.accessibilityRole(), .list)
    let orderedTabIdentifiers = (tabList.accessibilityChildren() ?? [])
      .compactMap { ($0 as? NSView)?.accessibilityIdentifier() }
      .filter { $0.hasPrefix("radius.native-shell.tab.") }
    XCTAssertEqual(
      orderedTabIdentifiers,
      [
        "radius.native-shell.tab.1",
        "radius.native-shell.tab.2",
        "radius.native-shell.tab.3",
      ]
    )
    XCTAssertEqual(identified["radius.native-shell.tab.1"]?.accessibilityValue() as? String, "Selected")

    controller.detach()
  }

  @MainActor
  func testRuntimeDragHarnessDispatchesThroughWindowAndCommitsExactReorder() throws {
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = try isolatedWindow()
    defer {
      window.close()
      XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
    }
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(
      shellId: "runtime-window-drag",
      activeTabId: 1,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One", active: true),
        RadiusNativeTab(tabId: 2, title: "Two"),
        RadiusNativeTab(tabId: 3, title: "Three"),
      ]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { intents.append($0) }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    window.orderFront(nil)
    window.contentView?.layoutSubtreeIfNeeded()

    XCTAssertTrue(
      controller.debugPerformTabDrag(
        sourceTabId: 3,
        targetTabId: 1,
        targetPosition: "before",
        durationMilliseconds: 0,
        sampleCount: 8
      ))
    XCTAssertTrue(
      waitUntil(timeout: 1) {
        intents.contains { $0["action"] as? String == "reorder-tab" }
      })

    let reorder = try XCTUnwrap(
      intents.last(where: { $0["action"] as? String == "reorder-tab" })
    )
    XCTAssertEqual(reorder["tabId"] as? Int, 3)
    XCTAssertEqual(reorder["tabIds"] as? [Int], [3])
    XCTAssertEqual(reorder["targetTabId"] as? Int, 1)
    XCTAssertEqual(reorder["targetPosition"] as? String, "before")
    XCTAssertEqual(reorder["index"] as? Int, 0)
  }

  @MainActor
  func testControllerProjectsAGroupEntryAndCommitsThatSamePlacement() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(
      shellId: "group-preview-controller",
      activeTabId: 1,
      tabs: [
        RadiusNativeTab(tabId: 2, title: "Grouped A"),
        RadiusNativeTab(tabId: 3, title: "Grouped B"),
        RadiusNativeTab(tabId: 1, title: "Source", active: true),
      ],
      tabGroups: [
        RadiusNativeTabGroup(id: "target", name: "Target", tabIds: [2, 3])
      ]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { intents.append($0) }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let rows = descendants(of: RadiusNativeTabRowView.self, in: try XCTUnwrap(window.contentView))
    let source = try XCTUnwrap(rows.first(where: { $0.item.tabIds == [1] }))
    let target = try XCTUnwrap(rows.first(where: { $0.item.tabIds == [2] }))
    let press = source.convert(CGPoint(x: 20, y: 17), to: nil)
    let targetPoint = target.convert(CGPoint(x: 20, y: 17), to: nil)

    source.mouseDown(with: mouseEvent(.leftMouseDown, location: press))
    source.mouseDragged(with: mouseEvent(.leftMouseDragged, location: targetPoint))

    XCTAssertEqual(controller.debugDragPlacement?.groupId, "target")
    XCTAssertEqual(controller.debugDragGhostItem?.groupId, "target")
    XCTAssertEqual(controller.debugDragGhostItem?.kind, .tab)
    XCTAssertEqual(controller.debugVisiblePreviewGroupIds, ["target"])
    XCTAssertEqual(source.layer?.opacity, 0)

    source.mouseUp(with: mouseEvent(.leftMouseUp, location: targetPoint))
    let reorder = try XCTUnwrap(intents.last(where: { $0["action"] as? String == "reorder-tab" }))
    let commandId = try XCTUnwrap(reorder["commandId"] as? String)
    XCTAssertEqual(reorder["targetGroupId"] as? String, "target")
    XCTAssertEqual(reorder["targetGroupTabIndex"] as? Int, 0)
    XCTAssertTrue(controller.debugHasPendingTabProjection)

    XCTAssertTrue(
      controller.acknowledge(
        commandResult: RadiusNativeShellCommandResult(
          shellId: state.shellId,
          commandId: commandId,
          sourceRevision: state.revision,
          sourceNativeRevision: state.nativeRevision,
          sourceNativeLayoutRevision: state.nativeLayoutRevision,
          status: .accepted,
          acceptedRevision: state.nativeRevision + 1,
          acceptedLayoutRevision: state.nativeLayoutRevision,
          message: nil
        )))

    controller.update(state: state, animated: false)
    XCTAssertTrue(controller.debugHasPendingTabProjection)
    XCTAssertEqual(controller.debugVisiblePreviewGroupIds, ["target"])

    let committedState = RadiusNativeBrowserShellState(
      protocolVersion: state.protocolVersion,
      revision: state.revision + 1,
      nativeRevision: state.nativeRevision + 1,
      nativeLayoutRevision: state.nativeLayoutRevision,
      shellId: state.shellId,
      profileName: state.profileName,
      accentColor: state.accentColor,
      dark: state.dark,
      sidebarCollapsed: state.sidebarCollapsed,
      activeTabId: state.activeTabId,
      sidebarWidth: state.sidebarWidth,
      projectsCollapsed: state.projectsCollapsed,
      tabs: state.tabs,
      tabGroups: [
        RadiusNativeTabGroup(id: "target", name: "Target", tabIds: [1, 2, 3])
      ],
      tabSections: state.tabSections,
      splitLayout: state.splitLayout
    )
    controller.update(state: committedState, animated: false)
    XCTAssertFalse(controller.debugHasPendingTabProjection)
    controller.detach()
  }

  @MainActor
  func testControllerUsesAnOverlayForWholeGroupDragging() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let state = RadiusNativeBrowserShellState(
      shellId: "group-overlay",
      activeTabId: 1,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One"),
        RadiusNativeTab(tabId: 2, title: "Two"),
        RadiusNativeTab(tabId: 3, title: "Three"),
      ],
      tabGroups: [
        RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1, 2])
      ]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { _ in }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let rows = descendants(of: RadiusNativeTabRowView.self, in: try XCTUnwrap(window.contentView))
    let header = try XCTUnwrap(rows.first(where: { $0.item.id == "group:a" }))
    let selectedRow = try XCTUnwrap(rows.first(where: { $0.item.id == "slot:tab:1" }))
    let groupedRows = rows.filter { $0.item.groupId == "a" }
    let press = header.convert(CGPoint(x: 20, y: 17), to: nil)
    let drag = CGPoint(x: press.x, y: press.y - 50)

    header.mouseDown(with: mouseEvent(.leftMouseDown, location: press))
    header.mouseDragged(with: mouseEvent(.leftMouseDragged, location: drag))

    XCTAssertTrue(controller.debugGroupDragOverlayAttached)
    XCTAssertTrue(controller.debugGroupDragOverlayIsFlipped)
    XCTAssertEqual(controller.debugGroupDragOverlaySnapshotFrames["group:a"]?.minY, 0)
    XCTAssertGreaterThan(
      try XCTUnwrap(controller.debugGroupDragOverlaySnapshotFrames["slot:tab:1"]?.minY),
      try XCTUnwrap(controller.debugGroupDragOverlaySnapshotFrames["group:a"]?.minY)
    )
    XCTAssertTrue(groupedRows.allSatisfy { $0.alphaValue == 0 })
    XCTAssertNil(controller.debugSelectionHighlightFrame)
    let selectedSnapshotFrame = try XCTUnwrap(controller.debugGroupDragOverlaySnapshotFrames[selectedRow.item.id])
    let selectedSnapshot = try XCTUnwrap(descendants(of: NSImageView.self, in: try XCTUnwrap(window.contentView))
      .first { $0.frame == selectedSnapshotFrame })
    let overlay = try XCTUnwrap(selectedSnapshot.superview)
    let selections = overlay.subviews.compactMap { $0 as? RadiusNativeTabSelectionSurface }
    XCTAssertEqual(selections.count, 1)
    let selection = try XCTUnwrap(selections.first)
    let rowSelection = selectedRow.selectionFrame(in: selectedRow)
    XCTAssertEqual(selection.frame, rowSelection.offsetBy(dx: selectedSnapshotFrame.minX, dy: selectedSnapshotFrame.minY))
    XCTAssertLessThan(try XCTUnwrap(overlay.subviews.firstIndex(of: selection)),
      try XCTUnwrap(overlay.subviews.firstIndex(of: selectedSnapshot)))
    XCTAssertTrue(selection.glassView?.isHidden == false || selection.debugFillColors != nil)

    header.mouseUp(with: mouseEvent(.leftMouseUp, location: drag))
    XCTAssertFalse(controller.debugGroupDragOverlayAttached)
    XCTAssertNotNil(controller.debugSelectionHighlightFrame)
    XCTAssertTrue(groupedRows.allSatisfy { $0.alphaValue == 1 })
    controller.detach()
  }

  @MainActor
  func testGroupReturnRestoresSelectionAfterAStateUpdateDuringLanding() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 0, y: 0, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let contentView = try XCTUnwrap(window.contentView)
    let sourceView = NSView(frame: contentView.bounds)
    contentView.addSubview(sourceView)
    let state = RadiusNativeBrowserShellState(
      shellId: "group-return-selection",
      activeTabId: 1,
      tabs: [RadiusNativeTab(tabId: 1, title: "One")],
      tabGroups: [RadiusNativeTabGroup(id: "a", name: "A", tabIds: [1])]
    )
    var reorderedGroup = false
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { intent in
        if intent["action"] as? String == "reorder-group" { reorderedGroup = true }
      }
    )
    controller.debugSetReducedMotion(false)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    contentView.layoutSubtreeIfNeeded()
    let initialSelection = try XCTUnwrap(controller.debugSelectionHighlightFrame)
    let rows = descendants(of: RadiusNativeTabRowView.self, in: contentView)
    let header = try XCTUnwrap(rows.first { $0.item.id == "group:a" })
    let press = header.convert(CGPoint(x: 20, y: 17), to: nil)
    let drag = CGPoint(x: press.x, y: press.y - 10)

    header.mouseDown(with: mouseEvent(.leftMouseDown, location: press))
    header.mouseDragged(with: mouseEvent(.leftMouseDragged, location: drag))
    XCTAssertTrue(controller.debugGroupDragOverlayAttached)
    header.mouseUp(with: mouseEvent(.leftMouseUp, location: press))
    XCTAssertFalse(reorderedGroup)
    XCTAssertTrue(controller.debugGroupDragOverlayAttached)

    controller.update(state: state, animated: false)
    XCTAssertNil(controller.debugSelectionHighlightFrame)

    XCTAssertTrue(waitUntil(timeout: 1) { !controller.debugGroupDragOverlayAttached })
    XCTAssertEqual(controller.debugSelectionHighlightFrame, initialSelection)
  }

  @MainActor
  func testWholeGroupProjectionMovesNeighborsAndKeepsTheHeaderTargetCanonical() throws {
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = try isolatedWindow()
    defer {
      window.close()
      XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
    }
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let state = RadiusNativeBrowserShellState(
      shellId: "group-neighbor-motion",
      tabs: [
        RadiusNativeTab(tabId: 1, title: "A One"),
        RadiusNativeTab(tabId: 2, title: "A Two"),
        RadiusNativeTab(tabId: 3, title: "B One"),
      ],
      tabGroups: [
        RadiusNativeTabGroup(id: "a", name: "Group A", tabIds: [1, 2]),
        RadiusNativeTabGroup(id: "b", name: "Group B", tabIds: [3]),
      ]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { _ in }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    defer {
      controller.detach()
      window.orderOut(nil)
    }
    window.orderFront(nil)
    window.contentView?.layoutSubtreeIfNeeded()

    let contentView = try XCTUnwrap(window.contentView)
    let rows = descendants(of: RadiusNativeTabRowView.self, in: contentView)
    let sourceHeader = try XCTUnwrap(rows.first(where: { $0.item.id == "group:a" }))
    let neighborHeader = try XCTUnwrap(rows.first(where: { $0.item.id == "group:b" }))
    let initialNeighborFrame = try XCTUnwrap(controller.debugRowFrameInRoot(for: "group:b"))
    let press = sourceHeader.convert(CGPoint(x: 20, y: 17), to: nil)
    let target = neighborHeader.convert(
      CGPoint(x: 20, y: neighborHeader.bounds.midY),
      to: nil
    )

    sourceHeader.mouseDown(with: mouseEvent(.leftMouseDown, location: press))
    sourceHeader.mouseDragged(with: mouseEvent(.leftMouseDragged, location: target))

    let projectedNeighborFrame = try XCTUnwrap(controller.debugProjectedFrame(for: "group:b"))
    let projectedSourceHeaderFrame = try XCTUnwrap(controller.debugProjectedFrame(for: "group:a"))
    XCTAssertEqual(controller.debugDragTargetFrame, projectedSourceHeaderFrame)
    XCTAssertNotEqual(initialNeighborFrame.minY, projectedNeighborFrame.minY)

    let presentedNeighborFrame = try XCTUnwrap(controller.debugRowFrameInRoot(for: "group:b"))
    XCTAssertEqual(presentedNeighborFrame.minY, projectedNeighborFrame.minY, accuracy: 0.001)

    sourceHeader.mouseDragged(with: mouseEvent(.leftMouseDragged, location: target))
    let retargetedNeighborFrame = try XCTUnwrap(controller.debugRowFrameInRoot(for: "group:b"))
    XCTAssertEqual(retargetedNeighborFrame.minY, projectedNeighborFrame.minY, accuracy: 0.001)

    sourceHeader.mouseDragged(with: mouseEvent(.leftMouseDragged, location: press))
    XCTAssertEqual(
      try XCTUnwrap(controller.debugProjectedFrame(for: "group:b")).minY,
      initialNeighborFrame.minY,
      accuracy: 0.001
    )
    let reversedNeighborFrame = try XCTUnwrap(controller.debugRowFrameInRoot(for: "group:b"))
    XCTAssertEqual(reversedNeighborFrame.minY, initialNeighborFrame.minY, accuracy: 0.001)
  }

  @MainActor
  func testControllerStreamsAndCommitsNativeTabTearOutIntent() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 120, y: 80, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(
      shellId: "native-tear-out-controller",
      activeTabId: 1,
      tabs: [RadiusNativeTab(tabId: 1, title: "One", active: true)]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { intents.append($0) }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let contentView = try XCTUnwrap(window.contentView)
    let source = try XCTUnwrap(
      descendants(of: RadiusNativeTabRowView.self, in: contentView)
        .first(where: { $0.item.tabIds == [1] })
    )
    let press = source.convert(CGPoint(x: 20, y: source.bounds.midY), to: nil)
    // Leaving the sidebar but remaining over the page is now pane insertion,
    // not a window tear-out. This fixture must leave the complete window.
    let outside = CGPoint(x: contentView.bounds.maxX + 60, y: press.y + 10)
    let fartherOutside = CGPoint(x: contentView.bounds.maxX + 90, y: press.y + 14)

    source.mouseDown(with: mouseEvent(.leftMouseDown, location: press))
    source.mouseDragged(with: mouseEvent(.leftMouseDragged, location: outside))
    source.mouseDragged(with: mouseEvent(.leftMouseDragged, location: fartherOutside))
    XCTAssertEqual(controller.debugDragPlacement, .tearout)
    source.mouseUp(with: mouseEvent(.leftMouseUp, location: fartherOutside))

    let tearOutIntents = intents.filter { $0["action"] as? String == "tab-tear-out" }
    // Release is a final input sample, resolved before the one semantic commit.
    XCTAssertEqual(tearOutIntents.compactMap { $0["phase"] as? String }, ["begin", "update", "update", "update", "commit"])
    XCTAssertEqual(tearOutIntents.compactMap { $0["sequence"] as? Int }, [0, 1, 2, 3, 4])
    XCTAssertEqual(Set(tearOutIntents.compactMap { $0["operationId"] as? String }).count, 1)
    XCTAssertTrue(tearOutIntents.allSatisfy { ($0["tabId"] as? Int) == 1 })
    XCTAssertTrue(tearOutIntents.allSatisfy { $0["pointer"] is [String: Any] })
    XCTAssertTrue(tearOutIntents.allSatisfy { $0["tabRect"] is [String: Any] })
    XCTAssertFalse(intents.contains { $0["action"] as? String == "reorder-tab" })

    controller.detach()
    window.orderOut(nil)
  }

  @MainActor
  func testControllerKeepsSplitTargetsUntilMouseUpAfterReenteringSidebar() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 120, y: 80, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    var intents: [[String: Any]] = []
    let state = RadiusNativeBrowserShellState(
      shellId: "native-tear-out-cancel-controller",
      activeTabId: 1,
      tabs: [
        RadiusNativeTab(tabId: 1, title: "One", active: true),
        RadiusNativeTab(tabId: 2, title: "Two"),
      ]
    )
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: state,
      intentHandler: { intents.append($0) }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let contentView = try XCTUnwrap(window.contentView)
    let source = try XCTUnwrap(
      descendants(of: RadiusNativeTabRowView.self, in: contentView)
        .first(where: { $0.item.tabIds == [1] })
    )
    let press = source.convert(CGPoint(x: 20, y: source.bounds.midY), to: nil)
    let outside = CGPoint(x: 420, y: press.y + 10)
    let reentered = CGPoint(x: press.x, y: press.y + 18)

    source.mouseDown(with: mouseEvent(.leftMouseDown, location: press))
    source.mouseDragged(with: mouseEvent(.leftMouseDragged, location: outside))
    source.mouseDragged(with: mouseEvent(.leftMouseDragged, location: reentered))

    let phases = intents
      .filter { $0["action"] as? String == "tab-tear-out" }
      .compactMap { $0["phase"] as? String }
    XCTAssertEqual(phases, ["begin", "update", "update"])

    source.mouseUp(with: mouseEvent(.leftMouseUp, location: reentered))
    XCTAssertEqual(intents.filter { $0["action"] as? String == "tab-tear-out" }
      .compactMap { $0["phase"] as? String }, phases + ["update", "cancel"])
    controller.detach()
    window.orderOut(nil)
  }
}

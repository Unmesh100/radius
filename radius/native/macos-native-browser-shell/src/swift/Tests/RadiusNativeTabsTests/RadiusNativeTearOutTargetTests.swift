import CoreGraphics
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeTearOutTargetTests: XCTestCase {
  @MainActor
  func testPaneSidebarPreviewRemovesOnlyDraggedMemberAndRestoresOnLeave() throws {
    _ = NSApplication.shared
    for count in [2, 3] {
      for sourceID in [1, 2] {
        let window = NSWindow(contentRect: .init(x: 80, y: 120, width: 900, height: 700),
          styleMask: [.borderless], backing: .buffered, defer: false)
        let source = NSView(frame: window.contentView!.bounds)
        window.contentView!.addSubview(source)
        let ids = Array(1...count)
        let state = RadiusNativeBrowserShellState(shellId: "residual", activeTabId: 1,
          tabs: ids.map { .init(tabId: $0, title: "Pane \($0)", active: $0 == 1) },
          splitLayout: .init(slots: [.init(id: "split", root: .split(id: "root", axis: .horizontal,
            children: ids.map { .leaf(id: "cell-\($0)", tabId: $0) }, sizes: nil))],
            activeSlotId: "split", focusedCellId: "cell-1"))
        var geometries: [RadiusNativeBrowserGeometry] = []
        var intents = 0
        let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
          intentHandler: { _ in intents += 1 }, geometryHandler: { geometries.append($0) })
        controller.debugSetReducedMotion(true)
        XCTAssertTrue(controller.attach())
        defer { controller.detach() }
        let content = try XCTUnwrap(window.contentView)
        let row = try XCTUnwrap(descendants(of: RadiusNativeTabRowView.self, in: content)
          .first { $0.item.tabIds == ids })
        let canonical = row.item
        let frame = try XCTUnwrap(controller.debugRowFrameInRoot(for: row.item.id))
        let remaining = ids.filter { $0 != sourceID }
        let targetLayout = geometries.last?.tearOutTargetLayout
        for after in [false, true] {
          let drop = RadiusNativePaneSidebarDrop(targetTabID: remaining[0], after: after, marker: .zero)
          let point = CGPoint(x: frame.midX, y: frame.midY)
          controller.updatePaneSidebarPreview(drop, point: point, sourceTabID: sourceID)
          XCTAssertEqual(row.item.id, canonical.id)
          XCTAssertEqual(row.item.tabIds, remaining)
          XCTAssertEqual(row.tab?.tabId, remaining[0])
          XCTAssertEqual(row.item.segments.map(\.tabId), count == 2 ? [] : remaining)
          XCTAssertEqual(row.item.title, remaining.map { "Pane \($0)" }.joined(separator: " · "))
          XCTAssertEqual(row.item.active, remaining.contains(1))
          XCTAssertNil(controller.debugSelectionHighlightFrame,
            "The committed split selection must yield to the pane ghost")
          XCTAssertEqual(row.debugBackgroundOpacity, 0,
            "Neither active nor inactive survivors may look like a second dragged row")
          let ghost = try XCTUnwrap(descendants(of: RadiusNativeTabRowView.self, in: content)
            .first { $0.item.id.hasPrefix("tearout-target-ghost:") })
          XCTAssertEqual(ghost.debugBackgroundOpacity, 1)
          XCTAssertFalse(ghost.item.active, "Drag styling must not mutate native selection")
          XCTAssertEqual(geometries.last?.tearOutTargetLayout, targetLayout,
            "Preview cannot alter canonical split membership or target geometry")
          let updates = row.debugPresentationUpdateCount
          let publications = geometries.count
          for _ in 0..<20 { controller.updatePaneSidebarPreview(drop, point: point, sourceTabID: sourceID) }
          XCTAssertEqual(row.debugPresentationUpdateCount, updates)
          XCTAssertEqual(geometries.count, publications)
          // A normal state reconciliation during hover must preserve the preview.
          controller.update(state: state, animated: false)
          XCTAssertEqual(row.item.tabIds, remaining)
          XCTAssertNil(controller.debugSelectionHighlightFrame)
          XCTAssertEqual(row.debugBackgroundOpacity, 0)
          if after {
            let session = try XCTUnwrap(controller.debugTearOutTargetPreview?.previewSessionId)
            XCTAssertTrue(controller.updateTearOutTarget(.init(action: .commit, previewSessionId: session,
              insertionIndex: nil, slotSizePx: nil, cursorScreenX: nil, cursorScreenY: nil,
              orientation: nil, tab: nil, group: nil), owner: .pane))
          } else {
            controller.updatePaneSidebarPreview(nil, point: .zero, sourceTabID: 0)
          }
          XCTAssertEqual(row.item, canonical)
          XCTAssertEqual(row.tab?.tabId, ids[0])
          XCTAssertNil(controller.debugTearOutTargetGhostFrame)
          XCTAssertNotNil(controller.debugSelectionHighlightFrame)
          XCTAssertEqual(row.debugBackgroundOpacity, 1)
        }
        XCTAssertEqual(intents, 0, "Hover and cancellation never commit extraction")
        controller.updatePaneSidebarPreview(.init(targetTabID: remaining[0], after: false, marker: .zero),
          point: .init(x: frame.midX, y: frame.midY), sourceTabID: sourceID)
        let panePreview = try XCTUnwrap(controller.debugTearOutTargetPreview)
        XCTAssertTrue(controller.updateTearOutTarget(.init(action: .enter,
          previewSessionId: "foreign-tab", insertionIndex: 0, slotSizePx: Double(panePreview.slotSize),
          cursorScreenX: 0, cursorScreenY: Double(panePreview.cursorScreenY), orientation: "vertical",
          tab: .init(active: false, favicon: nil, tabId: 99, title: "Other window", url: ""), group: nil)))
        XCTAssertEqual(row.item, canonical, "A different preview must restore the residual-row override")
        XCTAssertTrue(row.dragPreviewOwnsSelection, "External previews use the same selection owner")
        XCTAssertNil(controller.debugSelectionHighlightFrame)
        controller.updatePaneSidebarPreview(nil, point: .zero, sourceTabID: 0)
        XCTAssertEqual(controller.debugTearOutTargetPreview?.previewSessionId, "foreign-tab")
        XCTAssertFalse(window.isVisible)
      }
    }
  }

  private func descendants<T: NSView>(of type: T.Type, in root: NSView) -> [T] {
    root.subviews.flatMap { view -> [T] in
      let match = (view as? T).map { [$0] } ?? []
      return match + descendants(of: type, in: view)
    }
  }

  func testEnterAndUpdateKeepOneSessionAndPreserveDraggedIdentity() throws {
    let enter = try decodeEvent("""
      {
        "action": "enter",
        "previewSessionId": "preview-1",
        "insertionIndex": 1,
        "slotSizePx": 32,
        "cursorScreenX": 440,
        "cursorScreenY": 210,
        "orientation": "vertical",
        "tab": {
          "active": true,
          "favicon": "data:image/png;base64,AA==",
          "tabId": 42,
          "title": "Radius",
          "url": "https://radius.test"
        }
      }
      """)

    let preview = try XCTUnwrap(RadiusNativeTearOutTargetPreview(event: enter))
    XCTAssertEqual(preview.previewSessionId, "preview-1")
    XCTAssertEqual(preview.displayTabId, 42)
    XCTAssertEqual(preview.displayTitle, "Radius")
    XCTAssertEqual(preview.slotSize, 32)

    let update = try decodeEvent("""
      {
        "action": "update",
        "previewSessionId": "preview-1",
        "insertionIndex": 2,
        "slotSizePx": 34,
        "cursorScreenX": 440,
        "cursorScreenY": 278,
        "orientation": "vertical"
      }
      """)
    let updated = try XCTUnwrap(preview.updating(with: update))
    XCTAssertEqual(updated.insertionIndex, 2)
    XCTAssertEqual(updated.slotSize, 34)
    XCTAssertEqual(updated.cursorScreenY, 278)
    XCTAssertEqual(updated.displayTabId, 42)
    XCTAssertEqual(updated.displayTitle, "Radius")
  }

  func testPreviewRejectsHorizontalTargetsAndEmptyGroups() throws {
    let horizontal = try decodeEvent("""
      {
        "action": "enter",
        "previewSessionId": "preview-1",
        "insertionIndex": 0,
        "slotSizePx": 32,
        "cursorScreenX": 100,
        "cursorScreenY": 100,
        "orientation": "horizontal",
        "tab": {
          "active": false,
          "tabId": 1,
          "title": "Tab",
          "url": "https://radius.test"
        }
      }
      """)
    XCTAssertNil(RadiusNativeTearOutTargetPreview(event: horizontal))

    let emptyGroup = try decodeEvent("""
      {
        "action": "enter",
        "previewSessionId": "preview-2",
        "insertionIndex": 0,
        "slotSizePx": 32,
        "cursorScreenX": 100,
        "cursorScreenY": 100,
        "orientation": "vertical",
        "group": { "name": "Empty", "tabs": [] }
      }
      """)
    XCTAssertNil(RadiusNativeTearOutTargetPreview(event: emptyGroup))
  }

  func testProjectionCreatesOneGapWithoutMutatingCanonicalRows() {
    let slots = [
      RadiusNativeTearOutTargetRow(
        id: "tab:1",
        frame: CGRect(x: 8, y: 100, width: 230, height: 32)
      ),
      RadiusNativeTearOutTargetRow(
        id: "tab:2",
        frame: CGRect(x: 8, y: 134, width: 230, height: 32)
      ),
      RadiusNativeTearOutTargetRow(
        id: "tab:3",
        frame: CGRect(x: 8, y: 168, width: 230, height: 32)
      ),
    ]

    let projection = RadiusNativeTearOutTargetProjectionEngine.project(
      slots: slots,
      rows: slots,
      insertionIndex: 1,
      slotSize: 32,
      rowSpacing: 2,
      pointerY: 150,
      fallbackFrame: CGRect(x: 8, y: 100, width: 230, height: 32)
    )

    XCTAssertEqual(projection.gap, 34)
    XCTAssertEqual(projection.insertionY, 134)
    XCTAssertEqual(projection.rowFrames["tab:1"], slots[0].frame)
    XCTAssertEqual(
      projection.rowFrames["tab:2"],
      slots[1].frame.offsetBy(dx: 0, dy: 34)
    )
    XCTAssertEqual(
      projection.rowFrames["tab:3"],
      slots[2].frame.offsetBy(dx: 0, dy: 34)
    )
    XCTAssertEqual(projection.ghostFrame, CGRect(x: 8, y: 134, width: 230, height: 32))
    XCTAssertEqual(slots[1].frame, CGRect(x: 8, y: 134, width: 230, height: 32))
  }

  func testTargetLayoutEncodesStableSplitMembership() throws {
    let layout = RadiusNativeTearOutTargetLayout(
      tabBarRect: CGRect(x: 0, y: 132, width: 248, height: 210),
      slots: [
        RadiusNativeTearOutTargetSlot(
          tabId: 7,
          tabIds: [7, 8],
          rect: CGRect(x: 8, y: 132, width: 238, height: 32)
        )
      ]
    )
    let data = try JSONEncoder().encode(layout)
    let object = try XCTUnwrap(
      JSONSerialization.jsonObject(with: data) as? [String: Any]
    )
    XCTAssertEqual(object["orientation"] as? String, "vertical")
    let slots = try XCTUnwrap(object["slots"] as? [[String: Any]])
    XCTAssertEqual(slots.first?["tabId"] as? Int, 7)
    XCTAssertEqual(slots.first?["tabIds"] as? [Int], [7, 8])
  }

  @MainActor
  func testControllerOwnsTargetGapGhostAndCleanup() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    var geometries: [RadiusNativeBrowserGeometry] = []
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "tearout-target-controller",
        activeTabId: 1,
        tabs: [
          RadiusNativeTab(tabId: 1, title: "One", active: true),
          RadiusNativeTab(tabId: 2, title: "Two"),
          RadiusNativeTab(tabId: 3, title: "Three"),
        ]
      ),
      intentHandler: { _ in },
      geometryHandler: { geometries.append($0) }
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let contentView = try XCTUnwrap(window.contentView)
    let targetLayout = try XCTUnwrap(geometries.last?.tearOutTargetLayout)
    XCTAssertEqual(targetLayout.orientation, "vertical")
    XCTAssertEqual(targetLayout.slots.count, 3)
    let expectedGap = targetLayout.slots[1].rect.y - targetLayout.slots[0].rect.y
    let targetRow = try XCTUnwrap(
      descendants(of: RadiusNativeTabRowView.self, in: contentView)
        .first(where: { $0.item.tabIds == [2] })
    )
    let canonicalFrame = try XCTUnwrap(controller.debugRowFrameInRoot(for: targetRow.item.id))
    let pointInWindow = targetRow.convert(
      CGPoint(x: targetRow.bounds.midX, y: targetRow.bounds.midY),
      to: nil
    )
    let pointOnScreen = window.convertPoint(toScreen: pointInWindow)
    let electronScreenY = (NSScreen.screens.first?.frame.maxY ?? 0) - pointOnScreen.y
    let enter = RadiusNativeTearOutTargetEvent(
      action: .enter,
      previewSessionId: "preview-controller",
      insertionIndex: 1,
      slotSizePx: targetLayout.slots[0].rect.height,
      cursorScreenX: Double(pointOnScreen.x),
      cursorScreenY: Double(electronScreenY),
      orientation: "vertical",
      tab: RadiusNativeTearOutTargetTab(
        active: false,
        favicon: nil,
        tabId: 42,
        title: "Incoming",
        url: "https://incoming.radius"
      ),
      group: nil
    )

    XCTAssertTrue(controller.updateTearOutTarget(enter))
    XCTAssertEqual(controller.debugTearOutTargetPreview?.previewSessionId, "preview-controller")
    XCTAssertNotNil(controller.debugTearOutTargetGhostFrame)
    let incoming = try XCTUnwrap(
      descendants(of: RadiusNativeTabRowView.self, in: contentView)
        .first(where: { $0.item.tabIds == [42] })
    )
    XCTAssertFalse(incoming.item.active, "Drag styling must not select an uncommitted incoming tab")
    let material = try XCTUnwrap(descendants(of: RadiusNativeGlassEffectView.self, in: incoming).first)
    XCTAssertFalse(material.isHidden)
    XCTAssertEqual(incoming.debugBackgroundOpacity, 1)
    let projectedFrame = try XCTUnwrap(
      controller.debugRowFrameInRoot(for: targetRow.item.id)
    )
    XCTAssertEqual(
      projectedFrame.minY,
      canonicalFrame.minY + expectedGap,
      accuracy: 0.001
    )

    let leave = RadiusNativeTearOutTargetEvent(
      action: .leave,
      previewSessionId: "preview-controller",
      insertionIndex: nil,
      slotSizePx: nil,
      cursorScreenX: nil,
      cursorScreenY: nil,
      orientation: nil,
      tab: nil,
      group: nil
    )
    XCTAssertTrue(controller.updateTearOutTarget(leave))
    XCTAssertNil(controller.debugTearOutTargetPreview)
    XCTAssertNil(controller.debugTearOutTargetGhostFrame)
    let restoredFrame = try XCTUnwrap(
      controller.debugRowFrameInRoot(for: targetRow.item.id)
    )
    XCTAssertEqual(
      restoredFrame.minY,
      canonicalFrame.minY,
      accuracy: 0.001
    )
    // Pane extraction uses the actual incoming-tab presentation, not a
    // similarly styled custom ghost. Compare both paths at the same pointer.
    let panePoint = CGPoint(x: canonicalFrame.midX, y: canonicalFrame.midY)
    let drop = RadiusNativePaneSidebarDrop(targetTabID: 2, after: false, marker: .zero)
    controller.updatePaneSidebarPreview(drop, point: panePoint, sourceTabID: 1)
    let paneGhost = try XCTUnwrap(descendants(of: RadiusNativeTabRowView.self, in: contentView)
      .first(where: { $0.accessibilityIdentifier() == "radius.tearout-target-ghost" }))
    paneGhost.layoutSubtreeIfNeeded()
    let paneGhostFrame = try XCTUnwrap(controller.debugTearOutTargetGhostFrame)
    let paneRowFrames = [1, 2, 3].map { id in
      descendants(of: RadiusNativeTabRowView.self, in: contentView)
        .first(where: { $0.item.tabIds == [id] && $0 !== paneGhost })!.frame
    }
    let panePixels = try XCTUnwrap(paneGhost.bitmapImageRepForCachingDisplay(in: paneGhost.bounds))
    paneGhost.cacheDisplay(in: paneGhost.bounds, to: panePixels)
    let geometryCount = geometries.count
    for _ in 0..<20 { controller.updatePaneSidebarPreview(drop, point: panePoint, sourceTabID: 1) }
    XCTAssertEqual(geometries.count, geometryCount, "Pointer tracking cannot republish viewport geometry")
    XCTAssertEqual(controller.debugTearOutTargetGhostFrame, paneGhostFrame)
    controller.updatePaneSidebarPreview(nil, point: .zero, sourceTabID: 0)
    XCTAssertNil(controller.debugTearOutTargetGhostFrame)
    XCTAssertTrue(controller.updateTearOutTarget(.init(action: .enter,
      previewSessionId: "matching-detached-tab", insertionIndex: 1,
      slotSizePx: targetLayout.slots[0].rect.height,
      cursorScreenX: Double(pointOnScreen.x), cursorScreenY: Double(electronScreenY),
      orientation: "vertical", tab: .init(active: false, favicon: nil, tabId: 1,
        title: "One", url: ""), group: nil)))
    let tabGhost = try XCTUnwrap(descendants(of: RadiusNativeTabRowView.self, in: contentView)
      .first(where: { $0.accessibilityIdentifier() == "radius.tearout-target-ghost" }))
    tabGhost.layoutSubtreeIfNeeded()
    XCTAssertEqual(controller.debugTearOutTargetGhostFrame, paneGhostFrame)
    XCTAssertEqual([1, 2, 3].map { id in
      descendants(of: RadiusNativeTabRowView.self, in: contentView)
        .first(where: { $0.item.tabIds == [id] && $0 !== tabGhost })!.frame
    }, paneRowFrames)
    let tabPixels = try XCTUnwrap(tabGhost.bitmapImageRepForCachingDisplay(in: tabGhost.bounds))
    tabGhost.cacheDisplay(in: tabGhost.bounds, to: tabPixels)
    XCTAssertEqual(panePixels.representation(using: .png, properties: [:]),
      tabPixels.representation(using: .png, properties: [:]), "Both entry points draw identical row pixels")
    // A pane cleanup must never dismiss someone else's tear-out session.
    controller.updatePaneSidebarPreview(nil, point: .zero, sourceTabID: 0)
    XCTAssertEqual(controller.debugTearOutTargetPreview?.previewSessionId, "matching-detached-tab")
    controller.detach()
  }

  @MainActor
  func testCollapsedControllerPublishesCanonicalTargetAndRevealsWithoutResizingBrowser() throws {
    _ = NSApplication.shared
    let window = NSWindow(
      contentRect: CGRect(x: 80, y: 120, width: 900, height: 700),
      styleMask: [.borderless],
      backing: .buffered,
      defer: false
    )
    let sourceView = NSView(frame: window.contentView?.bounds ?? .zero)
    window.contentView?.addSubview(sourceView)
    let suiteName = "RadiusNativeTearOutTargetTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
    defer { defaults.removePersistentDomain(forName: suiteName) }
    var geometries: [RadiusNativeBrowserGeometry] = []
    let controller = RadiusNativeBrowserShellController(
      sourceView: sourceView,
      state: RadiusNativeBrowserShellState(
        shellId: "collapsed-tearout-target-controller",
        sidebarCollapsed: true,
        activeTabId: 1,
        singlePaneLayout: RadiusNativeSinglePaneLayout(
          layoutRevision: 4,
          enabled: true,
          targetWebContentsId: 91
        ),
        tabs: [
          RadiusNativeTab(tabId: 1, title: "One", active: true),
          RadiusNativeTab(tabId: 2, title: "Two"),
          RadiusNativeTab(tabId: 3, title: "Three"),
        ]
      ),
      intentHandler: { _ in },
      geometryHandler: { geometries.append($0) },
      sidebarPreferenceStore: RadiusNativeSidebarPreferenceStore(defaults: defaults)
    )
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    window.contentView?.layoutSubtreeIfNeeded()

    let initialGeometry = try XCTUnwrap(geometries.last)
    let initialTargetLayout = try XCTUnwrap(initialGeometry.tearOutTargetLayout)
    XCTAssertEqual(initialTargetLayout.slots.count, 3)
    XCTAssertGreaterThanOrEqual(initialTargetLayout.tabBarRect.x, 0)
    XCTAssertLessThanOrEqual(
      initialTargetLayout.tabBarRect.x + initialTargetLayout.tabBarRect.width,
      controller.debugSidebarFrameInRoot.width + RadiusNativeFloatingSidebarBackdrop.windowInset
    )
    XCTAssertGreaterThan(initialTargetLayout.tabBarRect.width, 0)
    XCTAssertNil(initialGeometry.sidebarFrame)
    XCTAssertEqual(try XCTUnwrap(initialGeometry.viewportRect).x, 6, accuracy: 0.001)
    XCTAssertLessThan(controller.debugSidebarFrameInRoot.minX, 0)
    XCTAssertEqual(controller.debugSidebarOpacity, 0, accuracy: 0.001)

    let targetRow = try XCTUnwrap(
      descendants(of: RadiusNativeTabRowView.self, in: try XCTUnwrap(window.contentView))
        .first(where: { $0.item.tabIds == [2] })
    )
    let pointInWindow = targetRow.convert(
      CGPoint(x: targetRow.bounds.midX, y: targetRow.bounds.midY),
      to: nil
    )
    let pointOnScreen = window.convertPoint(toScreen: pointInWindow)
    let electronScreenY = (NSScreen.screens.first?.frame.maxY ?? 0) - pointOnScreen.y
    let enter = RadiusNativeTearOutTargetEvent(
      action: .enter,
      previewSessionId: "collapsed-preview",
      insertionIndex: 1,
      slotSizePx: initialTargetLayout.slots[0].rect.height,
      cursorScreenX: Double(pointOnScreen.x),
      cursorScreenY: Double(electronScreenY),
      orientation: "vertical",
      tab: RadiusNativeTearOutTargetTab(
        active: false,
        favicon: nil,
        tabId: 42,
        title: "Incoming",
        url: "https://incoming.radius"
      ),
      group: nil
    )

    XCTAssertTrue(controller.updateTearOutTarget(enter))
    XCTAssertEqual(controller.debugSidebarFrameInRoot.minX, 6, accuracy: 0.001)
    XCTAssertEqual(controller.debugSidebarOpacity, 1, accuracy: 0.001)
    let revealedGeometry = try XCTUnwrap(geometries.last)
    XCTAssertNil(revealedGeometry.sidebarFrame)
    XCTAssertEqual(revealedGeometry.viewportRect, initialGeometry.viewportRect)
    XCTAssertEqual(revealedGeometry.tearOutTargetLayout?.tabBarRect, initialTargetLayout.tabBarRect)
    XCTAssertEqual(revealedGeometry.tearOutTargetLayout?.slots, initialTargetLayout.slots)
    XCTAssertGreaterThanOrEqual(try XCTUnwrap(controller.debugTearOutTargetGhostFrame).minX, 0)

    XCTAssertTrue(
      controller.updateTearOutTarget(
        RadiusNativeTearOutTargetEvent(
          action: .leave,
          previewSessionId: "collapsed-preview",
          insertionIndex: nil,
          slotSizePx: nil,
          cursorScreenX: nil,
          cursorScreenY: nil,
          orientation: nil,
          tab: nil,
          group: nil
        )
      )
    )
    XCTAssertLessThan(controller.debugSidebarFrameInRoot.minX, 0)
    XCTAssertEqual(controller.debugSidebarOpacity, 0, accuracy: 0.001)
    XCTAssertNil(controller.debugTearOutTargetGhostFrame)
    XCTAssertNotNil(geometries.last?.tearOutTargetLayout)
    controller.detach()
  }

  private func decodeEvent(_ json: String) throws -> RadiusNativeTearOutTargetEvent {
    try JSONDecoder().decode(
      RadiusNativeTearOutTargetEvent.self,
      from: Data(json.utf8)
    )
  }
}

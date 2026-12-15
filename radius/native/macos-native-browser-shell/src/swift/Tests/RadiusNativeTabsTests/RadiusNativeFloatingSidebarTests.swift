import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeFloatingSidebarTests: XCTestCase {
  private final class PointerWindow: NSWindow {
    var testPointerLocation: CGPoint = .zero
    override var mouseLocationOutsideOfEventStream: NSPoint { testPointerLocation }
  }

  private final class Canvas: NSView {
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
      NSColor(calibratedRed: 0.82, green: 0.96, blue: 0.96, alpha: 1).setFill()
      bounds.fill()
      "Page stays full width".draw(at: CGPoint(x: 370, y: 120),
        withAttributes: [.font: NSFont.systemFont(ofSize: 24), .foregroundColor: NSColor.darkGray])
    }
  }

  private func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }

  private func hit(_ canvas: NSView, at point: CGPoint) -> NSView? {
    canvas.hitTest(canvas.convert(point, to: canvas.superview))
  }

  private func withShell(dark: Bool = false, split: Bool = false, sidebarWidth: Double = 290,
    sidebarOnRight: Bool = false, pinnedTab: Bool = false, claimedTab: Bool = false,
    styleMask: NSWindow.StyleMask = [.borderless], motionCoordinator: RadiusTabMotionCoordinator? = nil,
    _ body: (RadiusNativeBrowserShellController, NSWindow, NSView,
      () -> RadiusNativeBrowserGeometry?, () -> [[String: Any]]) throws -> Void) throws {
    let window = PointerWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 720),
      styleMask: styleMask, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 1000, height: 720))
    window.contentView = canvas
    let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
    let suite = "FloatingSidebar.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    var geometry: RadiusNativeBrowserGeometry?
    var intents: [[String: Any]] = []
    let tabs: [RadiusNativeTab] = (pinnedTab
      ? [.init(tabId: 3, title: "Pinned Chat", url: "radius://chat", pinned: true)] : []) + [
      .init(tabId: 1, title: "Example", url: "https://example.test", active: true,
        agentControlId: claimedTab ? "agent:turn" : nil),
      .init(tabId: 2, title: "Documentation", url: "https://docs.example.test")
    ]
    let state = RadiusNativeBrowserShellState(revision: 1, nativeLayoutRevision: 3,
      shellId: "floating-sidebar", sidebarOnRight: sidebarOnRight,
      spaceCreation: .init(profileId: "work", profiles: [.init(id: "work", name: "Work")]),
      dark: dark, activeTabId: 1, sidebarWidth: sidebarWidth,
      singlePaneLayout: .init(enabled: !split, targetWebContentsId: split ? nil : 1,
        siteMenuVisible: true, siteActionEnabled: true),
      splitPaneToolbars: split ? tabs.map { tab in
        .init(presentationRevision: 1, cellId: "cell-\(tab.tabId)", tabId: tab.tabId,
          addressBarPresentation: .init(tabId: tab.tabId, url: tab.url),
          siteMenuVisible: true, siteActionEnabled: true)
      } : [], addressBarPresentation: .init(tabId: 1, url: "https://example.test"),
      nativeSplitControlEnabled: true, tabs: tabs,
      splitLayout: .init(slots: [.init(id: "slot", root: split
        ? .split(id: "split", axis: .horizontal,
          children: [.leaf(id: "cell-1", tabId: 1), .leaf(id: "cell-2", tabId: 2)], sizes: [0.5, 0.5])
        : .leaf(id: "cell-1", tabId: 1))], activeSlotId: "slot", focusedCellId: "cell-1"))
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentDelivery: .legacyJSON { intents.append($0) }, geometryHandler: { geometry = $0 },
      sidebarPreferenceStore: .init(defaults: defaults), motionCoordinator: motionCoordinator)
    controller.debugSetReducedMotion(true)
    XCTAssertTrue(controller.attach())
    canvas.layoutSubtreeIfNeeded()
    defer { controller.detach(); window.close(); defaults.removePersistentDomain(forName: suite) }
    try body(controller, window, canvas, { geometry }, { intents })
    XCTAssertFalse(window.isVisible, "Fixture must not show on the user's desktop")
  }

  private func mouse(_ type: NSEvent.EventType = .mouseMoved, at point: CGPoint,
    window: NSWindow, canvas: NSView) throws -> NSEvent {
    try XCTUnwrap(NSEvent.mouseEvent(with: type, location: canvas.convert(point, to: nil),
      modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
      eventNumber: 1, clickCount: type == .leftMouseDown ? 1 : 0, pressure: 0))
  }

  func testClaimedPageCannotCoverFloatingTabRowsOrFooter() throws {
    for split in [false, true] {
      for retainedPage in [false, true] {
        try withShell(split: split, claimedTab: true) { controller, window, canvas, _, intents in
          if retainedPage { XCTAssertTrue(controller.setSpacePresented(true)) }
          XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
          XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          canvas.layoutSubtreeIfNeeded()
          let rows = descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
          for tabID in [1, 2] {
            let row = try XCTUnwrap(rows.first { $0.item.tabIds.contains(tabID) })
            let segment = row.contextMenuSourceView(forTabId: tabID) ?? row
            let point = segment.convert(.init(x: segment.bounds.midX, y: segment.bounds.midY), to: canvas)
            let click = try mouse(.leftMouseDown, at: point, window: window, canvas: canvas)
            _ = controller.handleSidebarOverlayEvent(click)
            let target = hit(canvas, at: point)
            XCTAssertTrue(target === row || target?.isDescendant(of: row) == true,
              "Claimed page swallowed tab \(tabID); retained=\(retainedPage), split=\(split), hit=\(String(describing: target))")
          }
          let footer = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.add-space"
          })
          let footerPoint = footer.convert(.init(x: 14, y: 14), to: canvas)
          XCTAssertTrue(hit(canvas, at: footerPoint) === footer)
          let cover = try XCTUnwrap(descendants(canvas).first { $0 is RadiusNativeAgentControlView })
          let pagePoint = cover.convert(.init(x: cover.bounds.width * 0.9, y: 120), to: canvas)
          let coveredHit = hit(canvas, at: pagePoint)
          XCTAssertTrue(coveredHit === cover || coveredHit?.isDescendant(of: cover) == true,
            "Physical page input must still be blocked while the drawer is usable")
          XCTAssertTrue(controller.hideCollapsedSidebarOverlay())
          canvas.layoutSubtreeIfNeeded()
          let takeover = try XCTUnwrap(descendants(cover).first {
            $0.accessibilityIdentifier() == "radius.agent-control.take-control"
          } as? NSButton)
          let takeoverPoint = takeover.convert(.init(x: takeover.bounds.midX, y: takeover.bounds.midY), to: canvas)
          XCTAssertTrue(hit(canvas, at: takeoverPoint) === takeover)
          takeover.performClick(nil)
          XCTAssertEqual(intents().last?["command"] as? String, "agent-take-control")
          XCTAssertEqual(intents().last?["value"] as? String, "agent:turn")
        }
      }
    }
  }

  func testFloatingTabReorderUsesNativeRowsAndKeepsDrawerOpenThroughStateRefresh() throws {
    for retainedPage in [false, true] {
      for claimed in [false, true] {
        try withShell(claimedTab: claimed) { controller, window, canvas, readGeometry, intents in
          if retainedPage { XCTAssertTrue(controller.setSpacePresented(true)) }
          XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
          XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          canvas.layoutSubtreeIfNeeded()
          let geometry = readGeometry()
          let rows = descendants(canvas).compactMap { $0 as? RadiusNativeTabRowView }
          let source = try XCTUnwrap(rows.first { $0.item.tabIds == [1] })
          let target = try XCTUnwrap(rows.first { $0.item.tabIds == [2] })
          let start = source.convert(.init(x: source.bounds.midX, y: source.bounds.midY), to: canvas)
          let end = target.convert(.init(x: target.bounds.midX, y: target.bounds.height * 0.8), to: canvas)
          let hitSource = hit(canvas, at: start)
          XCTAssertTrue(hitSource === source || hitSource?.isDescendant(of: source) == true)
          source.mouseDown(with: try mouse(.leftMouseDown, at: start, window: window, canvas: canvas))
          source.mouseDragged(with: try mouse(.leftMouseDragged, at: end, window: window, canvas: canvas))
          let placement = try XCTUnwrap(controller.debugDragPlacement)
          for _ in 0..<3 {
            controller.update(state: controller.state, animated: false)
            source.mouseDragged(with: try mouse(.leftMouseDragged, at: end, window: window, canvas: canvas))
            XCTAssertEqual(controller.debugDragPlacement, placement)
            XCTAssertFalse(controller.hideCollapsedSidebarOverlayIfPointerOutside(.init(x: 800, y: 500)))
            XCTAssertTrue(controller.debugFloatingSidebarVisible)
          }
          source.mouseUp(with: try mouse(.leftMouseUp, at: end, window: window, canvas: canvas))
          let moves = intents().filter { $0["action"] as? String == "reorder-tab" }
          XCTAssertEqual(moves.count, 1)
          XCTAssertEqual(moves.first?["tabId"] as? Int, 1)
          XCTAssertEqual(moves.first?["targetTabId"] as? Int, 2)
          XCTAssertEqual(moves.first?["targetPosition"] as? String, "after")
          XCTAssertEqual(readGeometry()?.viewportRect, geometry?.viewportRect)
          XCTAssertEqual(readGeometry()?.splitViewports, geometry?.splitViewports)
          XCTAssertTrue(controller.debugSidebarCollapsed)
          XCTAssertTrue(controller.debugFloatingSidebarVisible)
        }
      }
    }
  }

  func testSwitchingBackToLeftRestoresNativeWindowButtonsAndTheirToolbarSpace() throws {
    try withShell(styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]) {
      controller, window, canvas, _, _ in
      let buttons = try RadiusNativeWindowChromePolicy.trafficLightButtonTypes.map { try XCTUnwrap(window.standardWindowButton($0)) }
      let left = controller.state
      let right = RadiusNativeBrowserShellState(shellId: left.shellId, sidebarOnRight: true,
        activeTabId: left.activeTabId, sidebarWidth: left.sidebarWidth,
        singlePaneLayout: left.singlePaneLayout, tabs: left.tabs)
      let back = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.navigate-back" })
      for next in [left, right, left, right, left] {
        controller.update(state: next)
        canvas.layoutSubtreeIfNeeded()
        XCTAssertTrue(buttons.allSatisfy { $0.isHidden == next.sidebarOnRight })
        if !next.sidebarOnRight {
          let nav = back.convert(back.bounds, to: canvas)
          for button in buttons {
            let frame = button.convert(button.bounds, to: canvas)
            XCTAssertLessThan(frame.maxX, nav.minX)
            XCTAssertEqual(frame.midY, nav.midY, accuracy: 0.01)
          }
        }
      }
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      XCTAssertTrue(buttons.allSatisfy(\.isHidden))
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      XCTAssertTrue(buttons.allSatisfy { !$0.isHidden })
      for floating in [true, false] {
        if !floating { XCTAssertTrue(controller.requestSidebarToggleFromShortcut()) }
        canvas.layoutSubtreeIfNeeded()
        let center = controller.debugSidebarFrameInRoot.minY + 24
        XCTAssertEqual(back.convert(back.bounds, to: canvas).midY, center, accuracy: 0.01)
        for button in buttons {
          XCTAssertEqual(button.convert(button.bounds, to: canvas).midY, center, accuracy: 0.01)
        }
      }
    }
  }

  func testChangingSidebarSideCrossfadesTheBrowserAndCommitsGeometryImmediately() throws {
    try withShell { controller, _, canvas, geometry, _ in
      let left = controller.state
      let right = RadiusNativeBrowserShellState(shellId: left.shellId, sidebarOnRight: true,
        activeTabId: left.activeTabId, sidebarWidth: left.sidebarWidth,
        singlePaneLayout: left.singlePaneLayout, tabs: left.tabs)
      controller.debugSetReducedMotion(false)
      for next in [right, left] {
        controller.update(state: next)
        let transition = try XCTUnwrap(canvas.layer?.animation(forKey: kCATransition) as? CATransition)
        XCTAssertEqual(transition.type, .fade)
        XCTAssertEqual(transition.duration, RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
        let sidebar = controller.debugSidebarFrameInRoot
        let card = try XCTUnwrap(geometry()?.browserCardFrame?.cgRect)
        XCTAssertTrue(next.sidebarOnRight ? sidebar.minX >= card.maxX : sidebar.maxX <= card.minX)
      }
      canvas.layer?.removeAnimation(forKey: kCATransition)
      controller.update(state: left)
      XCTAssertNil(canvas.layer?.animation(forKey: kCATransition))
      controller.debugSetReducedMotion(true)
      controller.update(state: right)
      XCTAssertNil(canvas.layer?.animation(forKey: kCATransition))
    }
  }

  func testCreationSwipeClipsHeaderToSidebarAndRestoresAtRest() throws {
    for right in [false, true] {
      try withShell(sidebarOnRight: right) { controller, window, canvas, geometry, _ in
        XCTAssertTrue(controller.setSpacePresented(true))
        let host = RadiusNativeSpacePageHost.forWindow(window)
        let views = descendants(canvas)
        let page = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeSpacePageView }.first { $0.onCreationTranslation != nil })
        let navigation = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeNavigationControlsView }.first { $0.sidebarLayout })
        let surface = try XCTUnwrap(views.compactMap { $0 as? RadiusNativeURLBarSurfaceView }.first { !$0.isHidden })
        let space = RadiusNativeSpace(id: "last", name: "Last", color: "#7788aa", active: true)
        for floating in [false, true] {
          if floating {
            XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
            XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          }
          host.update(page, eligible: true, spaceId: space.id)
          let sidebar = controller.debugSidebarFrameInRoot
          let card = try XCTUnwrap(geometry()?.browserCardFrame?.cgRect)
          let minX = right && !floating ? card.maxX : sidebar.minX
          let maxX = !right && !floating ? card.minX : sidebar.maxX
          let baseX = surface.convert(surface.bounds, to: canvas).minX
          for translation: CGFloat in [-80, -240, -40] {
            let excess = host.trackSwipe(from: page, spaces: [space], translation: translation, allowsSpaceCreation: true)
            XCTAssertGreaterThan(excess, 0)
            let mask = try XCTUnwrap(surface.layer?.mask)
            XCTAssertEqual(baseX - excess + mask.frame.minX, minX, accuracy: 0.01)
            XCTAssertEqual(mask.frame.width, maxX - minX)
            for view: NSView in [navigation, host.surface] {
              let clip = view.layer?.mask?.frame ?? view.bounds
              let painted = view.convert(clip, to: canvas)
              XCTAssertEqual(painted.minX, minX, accuracy: 0.01)
              XCTAssertEqual(painted.maxX, maxX, accuracy: 0.01)
            }
            XCTAssertFalse(surface.acceptsSpaceInput)
          }
          host.cancelSwipe(from: page, animated: false)
          XCTAssertNil(surface.layer?.mask)
          XCTAssertNil(host.surface.layer?.mask)
          XCTAssertTrue(surface.acceptsSpaceInput)
        }
      }
    }
  }

  func testSidebarContentSharesDockedAndFloatingGutters() throws {
    for right in [false, true] {
      for width in [180.0, 220, 360] {
        try withShell(sidebarWidth: width, sidebarOnRight: right, pinnedTab: true) { controller, _, canvas, _, _ in
          controller.updateAppUpdate(.init(visible: true, enabled: true))
          for floating in [false, true] {
            if floating {
              XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
              XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
            }
            canvas.layoutSubtreeIfNeeded()
            let card = controller.debugSidebarFrameInRoot
            let views = descendants(canvas)
            @MainActor func view(_ id: String) throws -> NSView {
              try XCTUnwrap(views.first { $0.accessibilityIdentifier() == id && !$0.isHiddenOrHasHiddenAncestor })
            }
            @MainActor func frame(_ view: NSView) -> CGRect { view.convert(view.bounds, to: canvas) }
            let field = try frame(view("radius.toolbar.address"))
            XCTAssertEqual(field.minX, card.minX + (right ? 6 : 8))
            XCTAssertEqual(field.maxX, card.maxX - (right && floating ? 6 : 8))
            if right {
              let toggle = try frame(view("radius.toolbar.toggle-sidebar"))
              XCTAssertEqual(field.minY - toggle.maxY, 6)
              XCTAssertEqual(canvas.bounds.maxX - field.maxX, 8)
            }
            XCTAssertEqual(try frame(view("radius.toolbar.navigate-back")).minX, field.minX)
            XCTAssertEqual(try frame(view("radius.toolbar.toggle-sidebar")).maxX, field.maxX)
            XCTAssertEqual(try frame(view("radius.native-shell.app-update")).minX, field.minX)
            XCTAssertEqual(try frame(view("radius.native-shell.add-space")).maxX, field.maxX)
            let rows = [
              try XCTUnwrap(view("radius.native-shell.projects-toggle").superview),
              try XCTUnwrap(view("radius.native-shell.clear-tabs").superview),
              try view("radius.native-shell.new-tab"),
            ]
            for row in rows {
              XCTAssertEqual(frame(row).minX, field.minX)
              XCTAssertEqual(frame(row).maxX, field.maxX)
            }
            for id in ["slot:tab:2", "slot:tab:3"] {
              let row = try XCTUnwrap(controller.debugRowFrameInRoot(for: id))
              XCTAssertEqual(row.minX, field.minX)
              XCTAssertEqual(row.maxX, field.maxX)
            }
          }
        }
      }
    }
  }

  func testRightSidebarResizesTowardPageAndRevealsOnlyFromRightEdge() throws {
    for split in [false, true] {
      try withShell(split: split, sidebarOnRight: true) { controller, window, canvas, readGeometry, _ in
        XCTAssertTrue(controller.setSpacePresented(true))
        let expanded = try XCTUnwrap(readGeometry())
        XCTAssertEqual(expanded.mainRendererFrame.cgRect, CGRect(x: 0, y: 0, width: 710, height: 720))
        XCTAssertEqual(expanded.sidebarFrame?.cgRect.minX, 710)
        let handle = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeSidebarResizeHandle }.first)
        XCTAssertEqual(handle.frame.midX, 707)
        handle.layoutSubtreeIfNeeded()
        let indicator = try XCTUnwrap(handle.layer?.sublayers?.first)
        let grip = handle.convert(indicator.frame, to: canvas)
        XCTAssertEqual(grip.midX, 707)
        XCTAssertGreaterThan(grip.minX, 704)
        XCTAssertLessThan(grip.maxX, 710)
        let start = CGPoint(x: 710, y: 350)
        XCTAssertTrue(hit(canvas, at: start) === handle)
        handle.mouseDown(with: try mouse(.leftMouseDown, at: start, window: window, canvas: canvas))
        let end = CGPoint(x: 680, y: 350)
        handle.mouseDragged(with: try mouse(.leftMouseDragged, at: end, window: window, canvas: canvas))
        handle.mouseUp(with: try mouse(.leftMouseUp, at: end, window: window, canvas: canvas))
        XCTAssertEqual(readGeometry()?.sidebarFrame?.cgRect.width, 320)
        let toggle = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar" })
        canvas.layoutSubtreeIfNeeded()
        let pinnedToggle = toggle.convert(toggle.bounds, to: canvas)
        XCTAssertEqual(pinnedToggle.maxX, 992)
        XCTAssertEqual(controller.debugSidebarAddressFrame.minX, 6)
        XCTAssertEqual(controller.debugSidebarAddressFrame.maxX, 318)
        XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
        let collapsed = try XCTUnwrap(readGeometry())
        XCTAssertEqual(collapsed.mainRendererFrame.cgRect, CGRect(x: 0, y: 0, width: 1000, height: 720))
        _ = controller.handleSidebarOverlayEvent(try mouse(at: .init(x: 2, y: 160), window: window, canvas: canvas))
        XCTAssertFalse(controller.debugFloatingSidebarVisible)
        let edge = try XCTUnwrap(descendants(canvas).compactMap { $0 as? RadiusNativeSidebarRevealEdge }.first)
        XCTAssertEqual(edge.frame.maxX, canvas.bounds.maxX)
        edge.mouseEntered(with: try mouse(at: .init(x: edge.frame.midX, y: 160), window: window, canvas: canvas))
        XCTAssertTrue(controller.debugFloatingSidebarVisible)
        XCTAssertEqual(controller.debugSidebarFrameInRoot.maxX, 998)
        canvas.layoutSubtreeIfNeeded()
        XCTAssertEqual(toggle.convert(toggle.bounds, to: canvas).maxX, controller.debugSidebarFrameInRoot.maxX - 6)
        XCTAssertEqual(readGeometry(), collapsed)
        let site = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.site-settings" })
        let siteFrame = site.convert(site.bounds, to: canvas)
        XCTAssertTrue(controller.debugSidebarFrameInRoot.contains(siteFrame))
        XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
        XCTAssertEqual(readGeometry()?.sidebarFrame?.cgRect.minX, 680)
      }
    }
  }

  func testCommandCollapseHoverRevealAndPinKeepThePageGeometryOwnedByCollapseState() throws {
    for dark in [false, true] {
      for split in [false, true] {
        try withShell(dark: dark, split: split) { controller, window, canvas, readGeometry, intents in
          let expanded = try XCTUnwrap(readGeometry())
          XCTAssertFalse(controller.debugFloatingSidebarVisible)
          XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
          let collapsed = try XCTUnwrap(readGeometry())
          XCTAssertTrue(controller.debugSidebarCollapsed)
          XCTAssertNil(collapsed.sidebarFrame)
          XCTAssertFalse(controller.debugFloatingSidebarVisible)
          let count = intents().count
          let hover = try mouse(at: .init(x: 2, y: 160), window: window, canvas: canvas)
          XCTAssertTrue(controller.handleSidebarOverlayEvent(hover) === hover)
          XCTAssertTrue(controller.debugFloatingSidebarVisible)
          XCTAssertTrue(controller.debugCollapsedSidebarOverlayVisible)
          XCTAssertTrue(controller.debugSidebarCollapsed)
          XCTAssertEqual(readGeometry(), collapsed, "Reveal must not resize single or split page viewports")
          XCTAssertEqual(intents().count, count, "Hover is presentation, not a tab search/model command")

          let backdrop = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.floating-sidebar-backdrop"
          })
          XCTAssertEqual(backdrop.frame, controller.debugSidebarFrameInRoot)
          XCTAssertEqual(backdrop.frame, CGRect(x: 6, y: 6, width: 296, height: 708))
          XCTAssertGreaterThan(backdrop.layer?.shadowOpacity ?? 0, 0)
          XCTAssertNotNil(backdrop.layer?.shadowPath)
          let material = try XCTUnwrap(backdrop.subviews.first as? RadiusNativeWindowBackdropView)
          XCTAssertEqual(material.glassView.cornerRadius, RadiusNativePageCorners.radius)
          XCTAssertTrue(material.glassView.isHidden, "The floating sidebar must not blur page content")
          XCTAssertEqual(material.layer?.backgroundColor?.alpha, 1, "Page text cannot show through the themed ground")
          if let fallback = material.glassView.effectView as? NSVisualEffectView {
            XCTAssertEqual(fallback.blendingMode, .withinWindow)
            XCTAssertNotNil(fallback.maskImage)
          } else if #available(macOS 26.0, *) {
            XCTAssertNotNil(material.glassView.effectView as? NSGlassEffectView)
          }
          XCTAssertEqual((material.layer?.mask as? CAShapeLayer)?.path, backdrop.layer?.shadowPath)
          let sidebar = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.sidebar"
          })
          XCTAssertEqual(sidebar.layer?.cornerRadius, RadiusNativePageCorners.radius)
          XCTAssertNil(sidebar.hitTest(sidebar.convert(.init(x: 0.5, y: 0.5), to: sidebar.superview)))
          for identifier in ["radius.toolbar.toggle-sidebar", "radius.toolbar.site-settings", "radius.native-shell.add-space"] {
            let button = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == identifier })
            XCTAssertFalse(button.isHiddenOrHasHiddenAncestor, identifier)
            let point = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: canvas)
            XCTAssertTrue(hit(canvas, at: point) === button || hit(canvas, at: point)?.isDescendant(of: button) == true,
              "\(identifier): \(String(describing: hit(canvas, at: point)))")
          }
          XCTAssertEqual(sidebar.frame.minY, 6)
          let settings = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.toolbar.site-settings"
          })
          let settingsFrame = settings.convert(settings.bounds, to: canvas)
          XCTAssertEqual(settingsFrame.midY, 70, accuracy: 0.001)
          XCTAssertTrue(backdrop.frame.contains(settingsFrame))
          let copy = try XCTUnwrap(descendants(canvas).first { $0.accessibilityLabel() == "Copy Link" })
          let copyFrame = copy.convert(copy.bounds, to: canvas)
          XCTAssertEqual(copyFrame.midY, settingsFrame.midY)
          XCTAssertEqual(settingsFrame.minX - copyFrame.maxX, 4)
          try render(canvas, name: "\(dark ? "dark" : "light")-\(split ? "split" : "single")")
          XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
          XCTAssertFalse(controller.debugSidebarCollapsed)
          XCTAssertFalse(controller.debugFloatingSidebarVisible)
          XCTAssertEqual(readGeometry()?.viewportRect, expanded.viewportRect)
          XCTAssertEqual(sidebar.layer?.cornerRadius, 0)
        }
      }
    }
  }

  func testPageClickAndEscapeDismissButPassThroughOrdinaryPageInput() throws {
    try withShell { controller, window, canvas, readGeometry, _ in
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      let collapsed = readGeometry()
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      let pageClick = try mouse(.leftMouseDown, at: .init(x: 600, y: 300), window: window, canvas: canvas)
      XCTAssertTrue(controller.handleSidebarOverlayEvent(pageClick) === pageClick)
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      XCTAssertEqual(readGeometry(), collapsed)
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
        modifierFlags: [], timestamp: 2, windowNumber: window.windowNumber, context: nil,
        characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
      XCTAssertNil(controller.handleSidebarOverlayEvent(escape))
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      XCTAssertTrue(controller.debugSidebarCollapsed)
    }
  }

  func testGuestReorderingCannotStealSidebarClicksOrCoverAHigherDialog() throws {
    try withShell(split: true) { controller, window, canvas, _, _ in
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      let button = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.add-space"
      })
      let point = button.convert(CGPoint(x: 14, y: 14), to: canvas)
      let guest = NSView(frame: canvas.bounds); guest.wantsLayer = true
      guest.layer?.zPosition = 1000
      canvas.addSubview(guest, positioned: .above, relativeTo: nil)
      let dialog = NSView(frame: CGRect(x: 500, y: 400, width: 100, height: 100)); dialog.wantsLayer = true
      dialog.layer?.zPosition = 3000
      canvas.addSubview(dialog, positioned: .above, relativeTo: nil)
      XCTAssertTrue(hit(canvas, at: point) === guest)
      let click = try mouse(.leftMouseDown, at: point, window: window, canvas: canvas)
      XCTAssertTrue(controller.handleSidebarOverlayEvent(click) === click)
      XCTAssertTrue(hit(canvas, at: point) === button)
      XCTAssertTrue(canvas.subviews.last === dialog)
      XCTAssertTrue(hit(canvas, at: .init(x: 550, y: 450)) === dialog)
    }
  }

  func testPaletteKeepsRevealedSidebarOpenAndRetainsItsOwnKeyboardOwnership() throws {
    try withShell { controller, window, canvas, _, _ in
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      XCTAssertTrue(controller.showOmnibox(request: .init(promptId: "sidebar-palette", targetTabId: 1,
        targetCellId: nil, sourceNativeLayoutRevision: 3,
        anchorRect: .init(x: 100, y: 100, width: 720, height: 300), initialValue: ""),
        inputHandler: { _ in }, resolveHandler: { _ in }))
      let click = try mouse(.leftMouseDown, at: .init(x: 500, y: 200), window: window, canvas: canvas)
      XCTAssertTrue(controller.handleSidebarOverlayEvent(click) === click)
      XCTAssertTrue(controller.debugFloatingSidebarVisible)
      let escape = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
        timestamp: 2, windowNumber: window.windowNumber, context: nil,
        characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
      XCTAssertTrue(controller.handleSidebarOverlayEvent(escape) === escape, "Palette owns Escape first")
      XCTAssertFalse(controller.hideCollapsedSidebarOverlayIfPointerOutside(.init(x: 800, y: 200)))
      XCTAssertTrue(controller.hideOmnibox(promptId: "sidebar-palette"))
      XCTAssertNil(controller.handleSidebarOverlayEvent(escape))
    }
  }

  func testHoverRevealRejectsPinnedFullscreenForeignAndDetachedWindows() throws {
    try withShell { controller, window, canvas, _, _ in
      let hover = try mouse(at: .init(x: 2, y: 160), window: window, canvas: canvas)
      _ = controller.handleSidebarOverlayEvent(hover)
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      let foreign = NSWindow(contentRect: .init(x: 0, y: 0, width: 200, height: 200),
        styleMask: [.borderless], backing: .buffered, defer: false)
      foreign.isReleasedWhenClosed = false; defer { foreign.close() }
      _ = controller.handleSidebarOverlayEvent(try mouse(at: .init(x: 2, y: 160), window: foreign, canvas: canvas))
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      let state = RadiusNativeBrowserShellState(shellId: "floating-sidebar", sidebarCollapsed: true,
        activeTabId: 1, contentFullscreen: true, tabs: controller.state.tabs)
      controller.update(state: state, animated: false)
      _ = controller.handleSidebarOverlayEvent(hover)
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      controller.detach()
      XCTAssertFalse(controller.revealCollapsedSidebarOverlay())
    }
  }

  func testNativeEdgeTrackingRevealsWithoutConsumingClicksAndMouseExitHides() throws {
    try withShell { controller, window, canvas, _, _ in
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      let edge = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.sidebar-reveal-edge"
      })
      XCTAssertFalse(edge.isHidden)
      XCTAssertNil(edge.hitTest(.init(x: 2, y: 120)))
      edge.updateTrackingAreas()
      XCTAssertTrue(edge.trackingAreas.contains { $0.options.contains(.mouseMoved) })
      let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered,
        location: canvas.convert(.init(x: 2, y: 120), to: nil), modifierFlags: [], timestamp: 1,
        windowNumber: window.windowNumber, context: nil, eventNumber: 1, trackingNumber: 1, userData: nil))
      edge.mouseEntered(with: event)
      XCTAssertTrue(controller.debugFloatingSidebarVisible)
      XCTAssertTrue(edge.isHidden)
      XCTAssertFalse(controller.hideCollapsedSidebarOverlayIfPointerOutside(.init(x: 100, y: 200)))
      XCTAssertTrue(controller.hideCollapsedSidebarOverlayIfPointerOutside(.init(x: 700, y: 200)))
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      XCTAssertFalse(edge.isHidden)
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      XCTAssertTrue(controller.hideCollapsedSidebarOverlayIfPointerOutside(.init(x: -20, y: 200)),
        "Leaving the window also dismisses the temporary panel")
    }
  }

  func testResizeAndRepeatedRevealKeepCardAndRowsBoundedWithoutChangingSavedCollapse() throws {
    try withShell { controller, window, canvas, readGeometry, intents in
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      let count = intents().count
      for size in [CGSize(width: 800, height: 600), CGSize(width: 1400, height: 900)] {
        window.setContentSize(size); canvas.layoutSubtreeIfNeeded()
        let collapsed = readGeometry()
        for _ in 0..<4 {
          XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          XCTAssertEqual(readGeometry(), collapsed)
          let backdrop = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.floating-sidebar-backdrop"
          })
          XCTAssertEqual(backdrop.frame.height, size.height - 12)
          XCTAssertEqual(backdrop.frame.minX, 6)
          XCTAssertEqual(backdrop.frame.minY, 6)
          XCTAssertEqual(size.height - backdrop.frame.maxY, 6)
          XCTAssertEqual(backdrop.frame.width, 296)
          let footer = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.add-space"
          })
          XCTAssertTrue(backdrop.frame.contains(footer.convert(footer.bounds, to: canvas)))
          let sidebar = try XCTUnwrap(footer.superview)
          let scroll = try XCTUnwrap(descendants(sidebar).first { ($0 as? NSScrollView)?.documentView?.accessibilityLabel() == "Open tabs" })
          assertFooterLayout(try footerViews(in: sidebar), scroll: scroll, sidebar: sidebar, tolerance: 0.001)
          XCTAssertTrue(controller.hideCollapsedSidebarOverlay())
          XCTAssertTrue(controller.debugSidebarCollapsed)
        }
      }
      XCTAssertEqual(intents().count, count, "Transient reveal never persists a new width/collapse state")
    }
  }

  func testToggleButtonHidesSidebarAndEdgeRevealCanPinAgain() throws {
    for dark in [false, true] {
      for split in [false, true] {
        try withShell(dark: dark, split: split) { controller, window, canvas, readGeometry, intents in
          let button = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
          } as? NSButton)
          let point = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: canvas)
          let frame = button.convert(button.bounds, to: canvas)
          let pointerWindow = try XCTUnwrap(window as? PointerWindow)
          pointerWindow.testPointerLocation = canvas.convert(point, to: nil)
          let expanded = try XCTUnwrap(readGeometry())
          let count = intents().count
          for _ in 0..<3 {
            pointerWindow.testPointerLocation = canvas.convert(point, to: nil)
            button.performClick(nil)
            canvas.layoutSubtreeIfNeeded()
            XCTAssertTrue(controller.debugSidebarCollapsed)
            XCTAssertFalse(controller.debugCollapsedSidebarOverlayVisible)
            XCTAssertFalse(controller.debugFloatingSidebarVisible)
            XCTAssertEqual(controller.debugSidebarOpacity, 0)
            XCTAssertLessThanOrEqual(controller.debugSidebarFrameInRoot.maxX, 0)
            XCTAssertNil(readGeometry()?.sidebarFrame, "Collapsing releases the sidebar's page reservation")
            _ = controller.handleSidebarOverlayEvent(try mouse(at: point, window: window, canvas: canvas))
            controller.update(state: controller.state, animated: false)
            XCTAssertFalse(controller.debugFloatingSidebarVisible, "The old pointer position and metadata cannot reopen it")
            try render(canvas, name: "toggle-hidden-\(dark ? "dark" : "light")-\(split ? "split" : "single")")
            let edge = CGPoint(x: 2, y: 160)
            pointerWindow.testPointerLocation = canvas.convert(edge, to: nil)
            _ = controller.handleSidebarOverlayEvent(try mouse(at: edge, window: window, canvas: canvas))
            XCTAssertTrue(controller.debugFloatingSidebarVisible)
            button.performClick(nil)
            canvas.layoutSubtreeIfNeeded()
            XCTAssertFalse(controller.debugSidebarCollapsed)
            XCTAssertFalse(controller.debugFloatingSidebarVisible)
            XCTAssertEqual(readGeometry()?.viewportRect, expanded.viewportRect)
            XCTAssertEqual(button.convert(button.bounds, to: canvas), frame)
          }
          let toggles = intents().dropFirst(count).filter { $0["action"] as? String == "set-sidebar-collapsed" }
          XCTAssertEqual(toggles.compactMap { $0["collapsed"] as? Bool }, [true, false, true, false, true, false])
        }
      }
    }
  }

  func testFloatingNavigationSharesBothAddressEdgesAndPreservesButtonSizes() throws {
    for dark in [false, true] {
      for split in [false, true] {
        for width in [180.0, 220, 290, 360] {
          try withShell(dark: dark, split: split, sidebarWidth: width) { controller, window, canvas, _, _ in
            let pointerWindow = try XCTUnwrap(window as? PointerWindow)
            let identifiers = ["toggle-sidebar", "navigate-back", "navigate-forward", "reload"]
            let controls = try identifiers.map { identifier in
              try XCTUnwrap(descendants(canvas).first {
                $0.accessibilityIdentifier() == "radius.toolbar.\(identifier)"
              } as? NSButton)
            }
            let originalFrames = controls.map { $0.convert($0.bounds, to: canvas) }
            for _ in 0..<2 {
              controls[0].performClick(nil)
              XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
              canvas.layoutSubtreeIfNeeded()
              XCTAssertTrue(controller.debugFloatingSidebarVisible)
              let address = try XCTUnwrap(descendants(canvas).first {
                $0.accessibilityIdentifier() == "radius.toolbar.address" && !$0.isHiddenOrHasHiddenAncestor
              })
              let addressFrame = address.convert(address.bounds, to: canvas)
              let frames = controls.map { $0.convert($0.bounds, to: canvas) }
              XCTAssertEqual(frames[1].minX, addressFrame.minX, accuracy: 0.001)
              XCTAssertEqual(frames[0].maxX, addressFrame.maxX)
              XCTAssertTrue(frames[0].contains(CGPoint(x: originalFrames[0].midX, y: originalFrames[0].midY)))
              let shift = frames[3].minX - originalFrames[3].minX
              XCTAssertGreaterThan(shift, 0)
              for index in 1...3 {
                XCTAssertEqual(frames[index], originalFrames[index].offsetBy(dx: shift, dy: controller.debugSidebarFrameInRoot.minY),
                  "Only translate the navigation controls; preserve their size and spacing")
                let point = CGPoint(x: frames[index].maxX - 1, y: frames[index].midY)
                XCTAssertTrue(hit(canvas, at: point) === controls[index],
                  "The right edge of the moved button must remain clickable")
              }
              pointerWindow.testPointerLocation = controls[3].convert(
                .init(x: controls[3].bounds.midX, y: controls[3].bounds.midY), to: nil)
              controls[3].mouseEntered(with: NSEvent())
              XCTAssertGreaterThan(controls[3].layer?.backgroundColor?.alpha ?? 0, 0)
              XCTAssertEqual(controls[3].convert(controls[3].bounds, to: canvas),
                frames[3])
              if width == 290 && !split {
                try render(canvas, name: "navigation-alignment-\(dark ? "dark" : "light")")
              }
              pointerWindow.testPointerLocation = .init(x: -100, y: -100)
              controls[3].mouseExited(with: NSEvent())
              controls[0].performClick(nil)
              canvas.layoutSubtreeIfNeeded()
              XCTAssertFalse(controller.debugSidebarCollapsed)
              XCTAssertEqual(controls.map { $0.convert($0.bounds, to: canvas) }, originalFrames,
                "Returning to the regular sidebar must restore the original layout")
            }
          }
        }
      }
    }
  }

  func testFooterAndScrollRegionFollowEverySidebarAnimationFrame() throws {
    try withShell { _, _, canvas, _, _ in
      let sidebar = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.sidebar"
      })
      let footer = try footerViews(in: sidebar)
      let scroll = try XCTUnwrap(descendants(sidebar).first { ($0 as? NSScrollView)?.documentView?.accessibilityLabel() == "Open tabs" })
      let initialFrame = sidebar.frame
      let scrollTop = scroll.frame.minY
      let frames = footer.map(\.frame)
      // Model the exact frame mutations made by the spring, including a
      // reversal. No shell relayout/renderer echo is allowed to repair them.
      for inset: CGFloat in [1, 2.5, 4, 6, 3.5, 1, 0] {
        sidebar.frame = initialFrame.insetBy(dx: 0, dy: inset)
        assertFooterLayout(footer, scroll: scroll, sidebar: sidebar)
        XCTAssertEqual(scroll.frame.minY, scrollTop, accuracy: 1)
        for (view, initial) in zip(footer, frames) {
          XCTAssertEqual(view.frame.size, initial.size, "Footer hit targets must not scale")
          XCTAssertEqual(view.frame.minX, initial.minX)
        }
      }
    }
  }

  func testAddressMatchesPinnedAndOrdinaryTabEdgesInBothSidebarModes() throws {
    for dark in [false, true] {
      for split in [false, true] {
        for width: Double in [180, 220, 290, 360] {
          try withShell(dark: dark, split: split, sidebarWidth: width, pinnedTab: true) {
            controller, window, canvas, readGeometry, _ in
            let toggle = try XCTUnwrap(descendants(canvas).first {
              $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
            } as? NSButton)
            let sidebar = try XCTUnwrap(descendants(canvas).first {
              $0.accessibilityIdentifier() == "radius.native-shell.sidebar"
            })
            let normalID = split ? "slot:slot" : "slot:tab:2"
            for collapsed in [false, true, false] {
              if controller.debugSidebarCollapsed != collapsed { toggle.performClick(nil) }
              if collapsed { XCTAssertTrue(controller.revealCollapsedSidebarOverlay()) }
              for size in [CGSize(width: 1000, height: 720), CGSize(width: 1100, height: 800)] {
                window.setContentSize(size)
                canvas.layoutSubtreeIfNeeded()
                let normal = try XCTUnwrap(controller.debugRowFrameInRoot(for: normalID))
                let pinned = try XCTUnwrap(controller.debugRowFrameInRoot(for: "slot:tab:3"))
                let address = try XCTUnwrap(descendants(canvas).first {
                  $0.accessibilityIdentifier() == "radius.toolbar.address" && !$0.isHiddenOrHasHiddenAncestor
                })
                let addressFrame = address.convert(address.bounds, to: canvas)
                XCTAssertEqual(addressFrame.minX, normal.minX, accuracy: 0.001)
                XCTAssertEqual(addressFrame.maxX, normal.maxX, accuracy: 0.001)
                XCTAssertEqual(addressFrame.minX, pinned.minX, accuracy: 0.001)
                XCTAssertEqual(addressFrame.maxX, pinned.maxX, accuracy: 0.001)
                XCTAssertEqual(sidebar.frame.maxX - addressFrame.maxX, 8, accuracy: 0.001)
                XCTAssertEqual(addressFrame.width, width - 10, accuracy: 0.001,
                  "Only the floating card grows; content keeps its docked width")
                let visualRightEdge = collapsed ? sidebar.frame.maxX
                  : try XCTUnwrap(readGeometry()?.browserCardFrame).cgRect.minX
                XCTAssertEqual(visualRightEdge - addressFrame.maxX, 8, accuracy: 0.001,
                  "Floating trailing padding must match the docked gap before the page")
                for id in ["radius.sidebar.copy-link", "radius.toolbar.site-settings"] {
                  let action = try XCTUnwrap(descendants(canvas).first {
                    $0.accessibilityIdentifier() == id && !$0.isHiddenOrHasHiddenAncestor
                  })
                  let frame = action.convert(action.bounds, to: canvas)
                  XCTAssertTrue(addressFrame.contains(frame), id)
                  let target = hit(canvas, at: CGPoint(x: frame.midX, y: frame.midY))
                  XCTAssertTrue(target === action || target?.isDescendant(of: action) == true, id)
                  if id == "radius.toolbar.site-settings" {
                    XCTAssertEqual(addressFrame.maxX - frame.maxX, 6, accuracy: 0.001)
                  }
                }
                XCTAssertEqual(readGeometry()?.sidebarFrame == nil, collapsed)
              }
              if width == 290 {
                try render(canvas, name: "aligned-\(dark ? "dark" : "light")-\(split ? "split" : "single")-\(collapsed ? "overlay" : "docked")")
              }
            }
            // No active pane uses the separate sidebar-owned placeholder.
            let empty = RadiusNativeBrowserShellState(revision: 2,
              shellId: "floating-sidebar", dark: dark, sidebarWidth: width, tabs: [])
            controller.update(state: empty, animated: false)
            for collapsed in [false, true] {
              if controller.debugSidebarCollapsed != collapsed { toggle.performClick(nil) }
              if collapsed { XCTAssertTrue(controller.revealCollapsedSidebarOverlay()) }
              canvas.layoutSubtreeIfNeeded()
              let fallback = try XCTUnwrap(descendants(canvas).first {
                $0.accessibilityIdentifier() == "radius.toolbar.address.sidebar" && !$0.isHiddenOrHasHiddenAncestor
              })
              let frame = fallback.convert(fallback.bounds, to: sidebar)
              XCTAssertEqual(frame.minX, 8)
              XCTAssertEqual(sidebar.bounds.maxX - frame.maxX, 8)
            }
          }
        }
      }
    }
  }

  func testToolbarHeightMatchesOnBothSidesThroughoutFocusModeTransitions() throws {
    for right in [false, true] {
      var now = 0.0
      let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
      try withShell(sidebarOnRight: right, styleMask: [.titled, .closable, .fullSizeContentView],
        motionCoordinator: RadiusTabMotionCoordinator(rowClock: clock)) { controller, _, canvas, _, _ in
        let buttons = try ["navigate-back", "reload", "toggle-sidebar"].map { id in
          try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.\(id)" })
        }
        controller.debugSetReducedMotion(false)
        @MainActor func advanceTransition() {
          for _ in 0..<60 {
            now += 1.0 / 60
            clock.advance()
            let sidebarY = controller.debugSidebarFrameInRoot.minY
            XCTAssertTrue((0...6).contains(sidebarY))
            for button in buttons {
              XCTAssertEqual(button.convert(button.bounds, to: canvas).midY, sidebarY + 24, accuracy: 0.01)
            }
          }
        }
        XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
        advanceTransition()
        XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
        advanceTransition()
        XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
        advanceTransition()
      }
    }
  }

  func testPinningRightPeekKeepsControlColumnsFixedThroughoutTheAnimation() throws {
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    try withShell(sidebarOnRight: true, motionCoordinator: RadiusTabMotionCoordinator(rowClock: clock)) {
      controller, _, canvas, _, _ in
      let controls = try ["radius.toolbar.navigate-back", "radius.toolbar.toggle-sidebar",
        "radius.toolbar.address", "radius.native-shell.add-space"].map { id in
          try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == id })
        }
      let toggle = try XCTUnwrap(controls[1] as? NSButton)
      @MainActor func columns() -> [CGFloat] {
        controls.map { $0.convert($0.bounds, to: canvas).midX }
      }
      @MainActor func tick() { now += 1.0 / 120; clock.advance(); canvas.layoutSubtreeIfNeeded() }
      let backdrop = try XCTUnwrap(descendants(canvas).first { $0 is RadiusNativeFloatingSidebarBackdrop })
      let docked = columns()
      controller.debugSetReducedMotion(false)
      toggle.performClick(nil)
      for _ in 0..<120 { tick() }
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      for _ in 0..<120 { tick() }
      XCTAssertEqual(columns(), docked)
      toggle.performClick(nil)
      XCTAssertFalse(backdrop.isHidden)
      XCTAssertEqual(backdrop.alphaValue, 1, accuracy: 0.001)
      var opacity = backdrop.alphaValue
      var intermediateSamples = 0
      for _ in 0..<20 {
        XCTAssertEqual(columns(), docked)
        tick()
        let next = backdrop.isHidden ? 0 : backdrop.alphaValue
        XCTAssertLessThanOrEqual(next, opacity)
        if next > 0 && next < opacity { intermediateSamples += 1 }
        opacity = next
      }
      XCTAssertGreaterThan(intermediateSamples, 2)
      XCTAssertTrue(backdrop.isHidden)

      XCTAssertFalse(controller.debugSidebarCollapsed)

      // Pin as soon as the toggle enters the window during the reveal spring.
      toggle.performClick(nil)
      for _ in 0..<120 { tick() }
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      for _ in 0..<30 {
        tick()
        if toggle.convert(toggle.bounds, to: canvas).midX < canvas.bounds.maxX { break }
      }
      let sample = 0.0001
      @MainActor func drawerX() -> CGFloat { controller.debugSidebarFrameInRoot.minX }
      let before = drawerX()
      now += sample; clock.advance()
      let atClick = drawerX()
      var remaining = abs(columns()[1] - docked[1])
      XCTAssertGreaterThan(remaining, 0.01)
      toggle.performClick(nil)
      now += sample; clock.advance()
      let incomingSpeed = (before - atClick) / sample
      let outgoingSpeed = (atClick - drawerX()) / sample
      let pinDuration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      let expectedSpeed = min(incomingSpeed, 3 * remaining / pinDuration)
      XCTAssertGreaterThan(expectedSpeed, 0)
      XCTAssertEqual(outgoingSpeed, expectedSpeed, accuracy: expectedSpeed * 0.05)
      for _ in 0..<30 {
        tick()
        let distance = abs(columns()[1] - docked[1])
        XCTAssertLessThanOrEqual(distance, remaining + 0.001)
        remaining = distance
      }
      XCTAssertEqual(remaining, 0, accuracy: 0.001)
    }
  }

  func testAnimatedToggleKeepsFooterAlignedWhileSidebarHides() throws {
    // Hidden windows do not receive their window-bound display-link callbacks.
    // Drive the production coordinator explicitly; do not depend on wall time.
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    try withShell(motionCoordinator: RadiusTabMotionCoordinator(rowClock: clock)) { controller, _, canvas, _, _ in
      let sidebar = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.sidebar"
      })
      let toggle = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
      } as? NSButton)
      let footer = try footerViews(in: sidebar)
      let scroll = try XCTUnwrap(descendants(sidebar).first { ($0 as? NSScrollView)?.documentView?.accessibilityLabel() == "Open tabs" })
      let footerX = footer.map(\.frame.minX)
      controller.debugSetReducedMotion(false)
      var observedIntermediateFrame = false
      for collapsed in [true, false] {
        toggle.performClick(nil)
        let duration = collapsed ? RadiusNativeMotionConfiguration.sidebarDismissDurationMilliseconds
          : RadiusNativeMotionConfiguration.sidebarRevealDurationMilliseconds
        for _ in 0..<9 {
          now += duration / 8_000
          clock.advance()
          assertFooterLayout(footer, scroll: scroll, sidebar: sidebar)
          XCTAssertEqual(footer.map(\.frame.minX), footerX,
            "Sidebar dismissal must not shift footer controls within the sidebar")
          XCTAssertEqual(scroll.frame.width, sidebar.bounds.width, accuracy: 1)
          if sidebar.frame.minX < 0 && sidebar.frame.maxX > 0 {
            observedIntermediateFrame = true
          }
        }
        // Finish the PR's spring before asserting settled geometry; the short
        // interaction interval above only samples its intermediate frames.
        for _ in 0..<180 { now += 1.0 / 60; clock.advance() }
        let inset = collapsed ? RadiusNativeFloatingSidebarBackdrop.windowInset : 0
        XCTAssertEqual(sidebar.frame.minY, inset, accuracy: 0.1)
        XCTAssertEqual(sidebar.frame.height, canvas.bounds.height - 2 * inset, accuracy: 0.1)
        XCTAssertFalse(controller.debugFloatingSidebarVisible)
        XCTAssertEqual(controller.debugSidebarOpacity, collapsed ? 0 : 1)
        assertFooterLayout(footer, scroll: scroll, sidebar: sidebar, tolerance: 0.001)
        for button in footer where !collapsed && !button.isHiddenOrHasHiddenAncestor {
          let point = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: canvas)
          let target = hit(canvas, at: point)
          XCTAssertTrue(target === button || target?.isDescendant(of: button) == true)
        }
        try render(canvas, name: collapsed ? "animated-footer-hidden" : "animated-footer-expanded")
      }
      XCTAssertTrue(observedIntermediateFrame, "Exercise the animation, not only reduced-motion layout")
    }
  }

  func testFooterContentAlignmentSurvivesFloatingRevealAndUtilityRelayouts() throws {
    for width: Double in [180, 181, 299, 320, 600] {
      try withShell(sidebarWidth: width) { controller, _, canvas, _, _ in
        let sidebar = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.native-shell.sidebar"
        })
        let footer = try footerViews(in: sidebar)
        let spaces = footer[0]
        let plus = footer[1]
        // The native width limits may clamp a requested resize (e.g. 600pt).
        let contentWidth = sidebar.bounds.width - RadiusNativeBrowserGeometryEngine.outerInset
        for floating in [false, true, false] {
          if controller.debugSidebarCollapsed != floating {
            XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
          }
          if floating { XCTAssertTrue(controller.revealCollapsedSidebarOverlay()) }
          for update in [false, true, false] {
            controller.updateAppUpdate(.init(visible: update, enabled: update))
            XCTAssertEqual(plus.frame.midX, contentWidth - 14)
            XCTAssertEqual(spaces.frame.midX, contentWidth / 2)
            XCTAssertEqual(plus.frame.midY, spaces.frame.midY)
            XCTAssertEqual(sidebar.bounds.maxY - plus.frame.midY, 24)
            let presentationGutter = floating ? RadiusNativeFloatingSidebarBackdrop.trailingSpace
              : RadiusNativeBrowserGeometryEngine.outerInset
            XCTAssertEqual(sidebar.bounds.maxX - plus.frame.maxX, 2 + presentationGutter)
          }
        }
      }
    }
  }

  private func footerViews(in sidebar: NSView) throws -> [NSView] {
    // Downloads lives in navigationControlsView; only space controls are
    // bottom-anchored to the floating card.
    try ["radius.native-shell.spaces", "radius.native-shell.add-space"].map { identifier in
      try XCTUnwrap(sidebar.subviews.first { $0.accessibilityIdentifier() == identifier })
    }
  }

  private func assertFooterLayout(_ footer: [NSView], scroll: NSView, sidebar: NSView,
    tolerance: CGFloat = 1, file: StaticString = #filePath, line: UInt = #line) {
    // AppKit rounds autoresized child frames while the spring's parent frame
    // is fractional. Allow that sub-point alignment in flight, but require
    // exact original padding at the settled integer frame.
    for view in footer {
      XCTAssertEqual(sidebar.bounds.maxY - view.frame.maxY, 24 - view.frame.height / 2,
        accuracy: tolerance, "Footer must remain anchored to the card, not its pre-animation height", file: file, line: line)
      XCTAssertEqual(view.frame.midY, sidebar.bounds.maxY - 24, accuracy: tolerance, file: file, line: line)
    }
    XCTAssertEqual(sidebar.bounds.maxY - scroll.frame.maxY, RadiusNativeSidebarBrowserGeometry.footerHeight,
      accuracy: tolerance, "Tab scrolling must leave room for the moving footer", file: file, line: line)
  }

  func testFocusModeKeepsThePageEdgeOppositeTheSidebarFixed() throws {
    for right in [false, true] {
      for split in [false, true] {
        try withShell(split: split, sidebarOnRight: right) { controller, _, canvas, geometry, _ in
          let docked = try XCTUnwrap(geometry()?.browserCardFrame?.cgRect)
          XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
          let hidden = try XCTUnwrap(geometry()?.browserCardFrame?.cgRect)
          XCTAssertEqual(right ? hidden.minX : hidden.maxX, right ? docked.minX : docked.maxX)
          XCTAssertEqual(hidden.minX, canvas.bounds.maxX - hidden.maxX)
          XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          XCTAssertEqual(geometry()?.browserCardFrame?.cgRect, hidden)
          XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
          XCTAssertEqual(geometry()?.browserCardFrame?.cgRect, docked)
        }
      }
    }
  }

  func testButtonCollapseStaysHiddenUntilEdgeRevealThenRetainsHoverDismissal() throws {
    try withShell { controller, window, canvas, readGeometry, intents in
      let pointerWindow = try XCTUnwrap(window as? PointerWindow)
      let button = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
      } as? NSButton)
      let inside = button.convert(CGPoint(x: button.bounds.midX, y: button.bounds.midY), to: canvas)
      pointerWindow.testPointerLocation = canvas.convert(inside, to: nil)
      button.performClick(nil)
      let collapsed = readGeometry()
      let count = intents().count
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.18))
      XCTAssertFalse(controller.debugFloatingSidebarVisible, "Clicking collapse must hide even with a stationary pointer")
      let edge = CGPoint(x: 2, y: 160)
      pointerWindow.testPointerLocation = canvas.convert(edge, to: nil)
      _ = controller.handleSidebarOverlayEvent(try mouse(at: edge, window: window, canvas: canvas))
      XCTAssertTrue(controller.debugFloatingSidebarVisible)

      let outside = CGPoint(x: 700, y: 200)
      pointerWindow.testPointerLocation = canvas.convert(outside, to: nil)
      _ = controller.handleSidebarOverlayEvent(try mouse(at: outside, window: window, canvas: canvas))
      XCTAssertTrue(controller.debugFloatingSidebarVisible, "Use the existing short mouse-exit grace period")
      pointerWindow.testPointerLocation = canvas.convert(inside, to: nil)
      _ = controller.handleSidebarOverlayEvent(try mouse(at: inside, window: window, canvas: canvas))
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.18))
      XCTAssertTrue(controller.debugFloatingSidebarVisible, "Returning cancels the pending dismissal")

      let sidebar = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.sidebar"
      })
      pointerWindow.testPointerLocation = canvas.convert(outside, to: nil)
      sidebar.mouseExited(with: try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseExited,
        location: pointerWindow.testPointerLocation, modifierFlags: [], timestamp: 2,
        windowNumber: window.windowNumber, context: nil, eventNumber: 2, trackingNumber: 1, userData: nil)))
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.18))
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      XCTAssertTrue(controller.debugSidebarCollapsed)
      XCTAssertEqual(readGeometry(), collapsed, "Hiding the temporary overlay must not resize the page again")
      XCTAssertEqual(intents().count, count, "Pointer exit must not persist another collapse command")
    }
  }

  func testInsetGutterKeepsHoverRevealReachableButStillPassesPageClicksThrough() throws {
    try withShell { controller, window, canvas, readGeometry, _ in
      let pointerWindow = try XCTUnwrap(window as? PointerWindow)
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      let collapsed = readGeometry()
      let edgePoint = CGPoint(x: 2, y: 160)
      pointerWindow.testPointerLocation = canvas.convert(edgePoint, to: nil)
      _ = controller.handleSidebarOverlayEvent(try mouse(at: edgePoint, window: window, canvas: canvas))
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.18))
      XCTAssertTrue(controller.debugFloatingSidebarVisible, "Inset must not make edge reveal flash then disappear")
      XCTAssertFalse(controller.hideCollapsedSidebarOverlayIfPointerOutside(CGPoint(x: 5, y: 160)))
      let gutterClick = try mouse(.leftMouseDown, at: edgePoint, window: window, canvas: canvas)
      XCTAssertTrue(controller.handleSidebarOverlayEvent(gutterClick) === gutterClick)
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      XCTAssertEqual(readGeometry(), collapsed)
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      XCTAssertTrue(controller.hideCollapsedSidebarOverlayIfPointerOutside(CGPoint(x: 100, y: 2)))
    }
  }

  func testExtraTrailingGlassBelongsToTheOverlayWithoutResizingContentOrPage() throws {
    try withShell(pinnedTab: true) { controller, window, canvas, readGeometry, _ in
      let sidebar = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.sidebar"
      })
      let contentWidth = CGFloat(controller.state.sidebarWidth)
      XCTAssertEqual(sidebar.bounds.width, contentWidth + RadiusNativeBrowserGeometryEngine.outerInset)
      let dockedRow = try XCTUnwrap(controller.debugRowFrameInRoot(for: "slot:tab:2"))
      let toggle = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
      } as? NSButton)
      toggle.performClick(nil)
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      let collapsed = readGeometry()
      XCTAssertEqual(sidebar.bounds.width, contentWidth + RadiusNativeFloatingSidebarBackdrop.trailingSpace)
      XCTAssertEqual(controller.debugRowFrameInRoot(for: "slot:tab:2")?.width, dockedRow.width)
      let gutter = CGPoint(x: sidebar.frame.maxX - 3, y: 200)
      XCTAssertGreaterThan(gutter.x, sidebar.frame.minX + contentWidth)
      XCTAssertTrue(hit(canvas, at: gutter) === sidebar,
        "The extra glass is sidebar background, not a click-through strip over the page")
      XCTAssertFalse(controller.hideCollapsedSidebarOverlayIfPointerOutside(gutter))
      let click = try mouse(.leftMouseDown, at: gutter, window: window, canvas: canvas)
      XCTAssertTrue(controller.handleSidebarOverlayEvent(click) === click)
      XCTAssertTrue(controller.debugFloatingSidebarVisible)
      XCTAssertEqual(readGeometry(), collapsed)
      XCTAssertTrue(controller.hideCollapsedSidebarOverlayIfPointerOutside(
        .init(x: sidebar.frame.maxX + 1, y: gutter.y)))
      XCTAssertEqual(readGeometry(), collapsed)
    }
  }

  func testPinningCancelsPendingOverlayHideAndShortcutCollapseStillHidesImmediately() throws {
    try withShell { controller, window, canvas, _, _ in
      let pointerWindow = try XCTUnwrap(window as? PointerWindow)
      let button = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
      } as? NSButton)
      button.performClick(nil)
      XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
      let outside = CGPoint(x: 700, y: 200)
      pointerWindow.testPointerLocation = canvas.convert(outside, to: nil)
      _ = controller.handleSidebarOverlayEvent(try mouse(at: outside, window: window, canvas: canvas))
      button.performClick(nil)
      RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.18))
      XCTAssertFalse(controller.debugSidebarCollapsed)
      XCTAssertFalse(button.isHiddenOrHasHiddenAncestor)
      XCTAssertEqual(controller.debugSidebarFrameInRoot.minX, 0)
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      XCTAssertTrue(controller.debugSidebarCollapsed)
      XCTAssertFalse(controller.debugFloatingSidebarVisible)
      XCTAssertFalse(controller.debugCollapsedSidebarOverlayVisible)
    }
  }

  private func render(_ view: NSView, name: String) throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_FLOATING_SIDEBAR_IMAGES"] else { return }
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
    view.cacheDisplay(in: view.bounds, to: bitmap)
    try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to:
      URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
  }
}

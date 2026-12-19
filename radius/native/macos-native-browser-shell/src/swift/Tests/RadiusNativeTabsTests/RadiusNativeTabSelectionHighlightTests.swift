import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeTabSelectionHighlightTests: XCTestCase {
  private final class Canvas: NSView { override var isFlipped: Bool { true } }

  private func fixture(_ body: (RadiusNativeTabSelectionHighlight, NSView, NSScrollView) throws -> Void) rethrows {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 300, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let sidebar = Canvas(frame: .init(x: 0, y: 0, width: 300, height: 700))
    sidebar.wantsLayer = true
    window.contentView = sidebar
    let scroll = NSScrollView(frame: .init(x: 0, y: 100, width: 300, height: 600))
    let document = Canvas(frame: .init(x: 0, y: 0, width: 300, height: 1400))
    document.wantsLayer = true
    scroll.documentView = document
    sidebar.addSubview(scroll)
    let highlight = RadiusNativeTabSelectionHighlight()
    highlight.attach(sidebar: sidebar, document: document, scrollView: scroll)
    defer { highlight.detach() }
    try body(highlight, sidebar, scroll)
    XCTAssertFalse(window.isVisible)
  }

  private func select(_ highlight: RadiusNativeTabSelectionHighlight, _ id: String, y: CGFloat,
    pinned: Bool = false) {
    highlight.select(id: id, frame: .init(x: 10, y: y, width: pinned ? 56 : 280, height: 34),
      pinned: pinned, cornerRadius: pinned ? 10 : 12, dark: false, appearance: .radiusDefaults)
  }

  func testLiveSelectionCompositeMatchesStandaloneNativeGlass() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let displayID = environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
      let output = environment["RADIUS_SELECTION_COLOR_ARTIFACTS"] else {
      throw XCTSkip("Requires an owned virtual display and output directory")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let window = NSWindow(contentRect: .init(x: screen.frame.minX + 60,
      y: screen.frame.minY + 60, width: 400, height: 160), styleMask: [.borderless],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let sidebar = Canvas(frame: .init(x: 0, y: 0, width: 400, height: 160))
    sidebar.wantsLayer = true
    window.contentView = sidebar
    let scroll = NSScrollView(frame: sidebar.bounds)
    scroll.drawsBackground = false
    let document = Canvas(frame: sidebar.bounds)
    document.wantsLayer = true
    scroll.documentView = document
    sidebar.addSubview(scroll)
    let baseline = RadiusNativeTabSelectionSurface(frame: .init(x: 20, y: 50, width: 160, height: 40))
    let rowFill = RadiusNativeTabSelectionSurface(frame: .init(x: 220, y: 50, width: 160, height: 40))
    rowFill.layer?.zPosition = 0.25
    document.addSubview(baseline)
    document.addSubview(rowFill)
    let highlight = RadiusNativeTabSelectionHighlight()
    highlight.attach(sidebar: sidebar, document: document, scrollView: scroll)
    highlight.onPresentationChanged = { [weak highlight] in
      guard let highlight else { return }
      rowFill.excludeFill(under: highlight.documentSurface, cornerRadius: highlight.cornerRadius)
    }
    defer { highlight.detach() }
    try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
    window.orderFront(nil)
    for dark in [false, true] {
      sidebar.layer?.backgroundColor = (dark
        ? NSColor(srgbRed: 36.0/255, green: 36.0/255, blue: 44.0/255, alpha: 1)
        : NSColor(srgbRed: 228.0/255, green: 228.0/255, blue: 228.0/255, alpha: 1)).cgColor
      baseline.configure(selected: true, dark: dark, cornerRadius: 12, appearance: .radiusDefaults, style: .selectedTab)
      rowFill.configure(selected: true, dark: dark, cornerRadius: 12, appearance: .radiusDefaults, components: .fill)
      highlight.select(id: "selected", frame: rowFill.frame, pinned: false, cornerRadius: 12,
        dark: dark, appearance: .radiusDefaults)
      sidebar.layoutSubtreeIfNeeded()
      sidebar.displayIfNeeded()
      CATransaction.flush()
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
      let path = URL(fileURLWithPath: output).appendingPathComponent(dark ? "dark.png" : "light.png")
      let capture = Process()
      capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      capture.arguments = ["-x", "-o", "-l", String(window.windowNumber), path.path]
      try capture.run(); capture.waitUntilExit()
      XCTAssertEqual(capture.terminationStatus, 0)
      let bitmap = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: path)))
      let scale = CGFloat(bitmap.pixelsWide) / sidebar.bounds.width
      for y in [60, 70, 80] {
        let reference = try XCTUnwrap(bitmap.colorAt(x: Int(100 * scale), y: Int(CGFloat(y) * scale))?.usingColorSpace(.sRGB))
        let actual = try XCTUnwrap(bitmap.colorAt(x: Int(300 * scale), y: Int(CGFloat(y) * scale))?.usingColorSpace(.sRGB))
        XCTAssertEqual(actual.redComponent, reference.redComponent, accuracy: 2.0/255)
        XCTAssertEqual(actual.greenComponent, reference.greenComponent, accuracy: 2.0/255)
        XCTAssertEqual(actual.blueComponent, reference.blueComponent, accuracy: 2.0/255)
      }
    }
  }

  func testLiveSidebarKeepsOnlySharedGlassAcrossRepeatedTabSelection() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let displayID = environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
      let output = environment["RADIUS_SELECTION_COLOR_ARTIFACTS"] else {
      throw XCTSkip("Requires an owned virtual display and output directory")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSWindow(contentRect: .init(x: screen.frame.minX + 60,
      y: screen.frame.minY + 60, width: 880, height: 640), styleMask: [.borderless],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let root = try XCTUnwrap(window.contentView)
    let source = NSView(frame: root.bounds)
    root.addSubview(source)
    let suite = "LiveSelectionGlass.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let titles = ["Mail", "Calendar", "Design library", "Radius tab materials", "Project notes", "Research"]
    func state(_ active: Int, dark: Bool, revision: Int, loading: Bool = false) -> RadiusNativeBrowserShellState {
      .init(revision: revision, shellId: "live-selection-glass", profileName: "Radius",
        dark: dark, activeTabId: active,
        singlePaneLayout: .init(enabled: true, targetWebContentsId: active),
        addressBarPresentation: .init(tabId: active, url: "https://example.test/\(active)",
          loading: loading, loadProgress: loading ? 0.06 : 1),
        tabs: (1...70).map { id in
          .init(tabId: id, title: id <= titles.count ? titles[id - 1] : "Reference \(id)",
            url: "https://example.test/\(id)", active: id == active, pinned: id <= 2,
            loading: id == active && loading, canGoBack: true, canGoForward: true)
        }, tabGroups: [.init(id: "design", name: "Design", tabIds: [3, 4, 5], projectId: "design")])
    }
    let controller = RadiusNativeBrowserShellController(sourceView: source,
      state: state(4, dark: false, revision: 0), intentDelivery: .legacyJSON { _ in },
      sidebarPreferenceStore: .init(defaults: defaults))
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    controller.debugSetReducedMotion(true)
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    window.orderFront(nil)
    let addressSurface = try XCTUnwrap(descendants(root).compactMap { $0 as? RadiusNativeURLBarSurfaceView }.first)
    let addressGlass = try XCTUnwrap(addressSurface.subviews.first as? RadiusNativeGlassEffectView)
    let addressFrame = addressSurface.frame
    var revision = 0
    for dark in [false, true] {
      for active in Array(1...70) + [4] {
        revision += 1
        controller.update(state: state(active, dark: dark, revision: revision, loading: true), animated: false)
        root.layoutSubtreeIfNeeded()
        XCTAssertTrue(descendants(root).contains { $0 === addressSurface })
        XCTAssertTrue(addressGlass.superview === addressSurface)
        XCTAssertEqual(addressSurface.frame, addressFrame)
        revision += 1
        controller.update(state: state(active, dark: dark, revision: revision, loading: false), animated: false)
        root.layoutSubtreeIfNeeded()
        XCTAssertTrue(descendants(root).contains { $0 === addressSurface })
        XCTAssertEqual(addressSurface.frame, addressFrame)
        let surfaces = descendants(root).compactMap { $0 as? RadiusNativeTabSelectionSurface }
        let glassOwners = surfaces.filter { $0.glassView != nil }
        XCTAssertEqual(glassOwners.count, 2, "Tab count and selection history must not accumulate native effects")
        XCTAssertTrue(glassOwners.allSatisfy { $0.identifier?.rawValue.hasPrefix("radius.tab.selection-glide.") == true })
      }
      if let scroll = descendants(root).compactMap({ $0 as? NSScrollView }).first(where: { scroll in
        scroll.documentView.map { descendants($0).contains { $0 is RadiusNativeTabRowView } } ?? false
      }) {
        scroll.contentView.scroll(to: .zero)
        scroll.reflectScrolledClipView(scroll.contentView)
      }
      root.displayIfNeeded()
      CATransaction.flush()
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
      try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
      let path = URL(fileURLWithPath: output).appendingPathComponent("sidebar-\(dark ? "dark" : "light").png")
      let capture = Process()
      capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      capture.arguments = ["-x", "-o", "-l", String(window.windowNumber), path.path]
      try capture.run(); capture.waitUntilExit()
      XCTAssertEqual(capture.terminationStatus, 0)
    }
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }

  func testHoverExclusionFollowsImmediateSelectionAndClear() throws {
    try fixture { highlight, _, scroll in
      let hover = RadiusNativeTabSelectionSurface(frame: .init(x: 10, y: 120, width: 280, height: 34))
      try XCTUnwrap(scroll.documentView).addSubview(hover)
      hover.configure(selected: true, dark: false, cornerRadius: 12,
        appearance: .radiusDefaults, components: .fill)
      hover.layoutSubtreeIfNeeded()
      let fill = try XCTUnwrap(hover.layer?.sublayers?.compactMap { $0 as? CAGradientLayer }.first)
      highlight.onPresentationChanged = { [weak highlight] in
        guard let highlight else { return }
        hover.excludeFill(under: highlight.documentSurface, cornerRadius: highlight.cornerRadius)
      }
      select(highlight, "source", y: 120)
      XCTAssertNil(fill.mask)
      select(highlight, "destination", y: 220)
      let landed = try XCTUnwrap((fill.mask as? CAShapeLayer)?.path)
      XCTAssertFalse(landed.contains(.init(x: 140, y: 17), using: .evenOdd),
        "The landed selection replaces the hover without stacking translucent fills")
      highlight.clear()
      XCTAssertNil(fill.mask, "Clearing selection must not leave a hole in hover")
    }
  }

  func testPinnedCrossingUsesComplementaryClipsAndNoHitTargets() throws {
    try fixture { highlight, sidebar, scroll in
      select(highlight, "pinned", y: 54, pinned: true)
      XCTAssertTrue(highlight.documentSurface.isHidden)
      XCTAssertFalse(highlight.pinnedSurface.superview!.isHidden)
      select(highlight, "normal", y: 150)
      XCTAssertFalse(highlight.documentSurface.isHidden)
      XCTAssertTrue(highlight.pinnedSurface.superview!.isHidden)
      let pinnedFrame = highlight.pinnedSurface.convert(highlight.pinnedSurface.bounds, to: sidebar)
      let normalFrame = highlight.documentSurface.convert(highlight.documentSurface.bounds, to: sidebar)
      XCTAssertEqual(pinnedFrame, normalFrame, "Two clip spaces, one logical rectangle")
      XCTAssertNil(highlight.pinnedSurface.debugFillColors)
      XCTAssertNil(highlight.documentSurface.debugFillColors)
      let pinnedGlass = try XCTUnwrap(highlight.pinnedSurface.glassView)
      let documentGlass = try XCTUnwrap(highlight.documentSurface.glassView)
      XCTAssertFalse(pinnedGlass.isHidden)
      XCTAssertFalse(documentGlass.isHidden)
      XCTAssertEqual(pinnedGlass.cornerRadius, documentGlass.cornerRadius,
        "Both projections use the selected row’s corner radius")
      XCTAssertGreaterThan(try XCTUnwrap(highlight.documentSurface.layer?.zPosition), 0.25)
      XCTAssertEqual(highlight.pinnedSurface.superview!.frame.maxY, scroll.frame.minY)
      XCTAssertNil(highlight.pinnedSurface.hitTest(.zero))
      XCTAssertNil(highlight.documentSurface.hitTest(.zero))
      XCTAssertNil(highlight.pinnedSurface.superview!.hitTest(.zero))
      XCTAssertFalse(highlight.documentSurface.isAccessibilityElement())
      XCTAssertTrue(highlight.pinnedSurface.superview!.isHidden)
      XCTAssertEqual(highlight.documentSurface.layer?.zPosition, 0.5)
      XCTAssertEqual(try XCTUnwrap(highlight.documentSurface.layer?.sublayers?.compactMap { $0 as? CAGradientLayer }.first).cornerRadius, 12)
    }
  }

  func testScrollingAndResizeTrackWithoutStartingAnotherAnimation() {
    fixture { highlight, sidebar, scroll in
      select(highlight, "normal", y: 320)
      scroll.contentView.scroll(to: .init(x: 0, y: 180))
      highlight.track(frame: .init(x: 10, y: 140, width: 220, height: 34))
      XCTAssertEqual(highlight.frame.minY, 140)
      XCTAssertEqual(highlight.frame.width, 220)
      XCTAssertEqual(highlight.documentSurface.convert(highlight.documentSurface.bounds, to: sidebar), highlight.frame)
      XCTAssertTrue(highlight.pinnedSurface.superview!.isHidden)
      select(highlight, "next", y: 340)
      XCTAssertEqual(highlight.frame.minY, 340)
      highlight.track(frame: .init(x: 10, y: 320, width: 280, height: 34))
      XCTAssertEqual(highlight.frame.minY, 320)
    }
  }

  func testPinningTheSelectedSlotUpdatesItsClipWithoutChangingIdentity() {
    fixture { highlight, _, _ in
      select(highlight, "same-slot", y: 320)
      select(highlight, "same-slot", y: 54, pinned: true)
      XCTAssertTrue(highlight.documentSurface.isHidden)
      XCTAssertFalse(highlight.pinnedSurface.superview!.isHidden)
      XCTAssertEqual(highlight.frame.width, 56)
      select(highlight, "same-slot", y: 320)
      XCTAssertFalse(highlight.documentSurface.isHidden)
      XCTAssertTrue(highlight.pinnedSurface.superview!.isHidden)
      XCTAssertEqual(highlight.frame.width, 280)
    }
  }

  func testClearAndDetachRemoveSelection() {
    fixture { highlight, _, _ in
      select(highlight, "first", y: 120)
      select(highlight, "second", y: 460)
      XCTAssertEqual(highlight.frame.minY, 460)
      select(highlight, "third", y: 120)
      highlight.clear()
      XCTAssertNil(highlight.selectedID)
      XCTAssertTrue(highlight.documentSurface.isHidden)
      XCTAssertTrue(highlight.pinnedSurface.superview!.isHidden)
      select(highlight, "fourth", y: 300)
      highlight.detach()
      XCTAssertNil(highlight.documentSurface.superview)
      XCTAssertNil(highlight.pinnedSurface.superview?.superview)
    }
  }

  func testProductionRowBackgroundStaysBelowGlassAndIsRemovedWithItsRow() throws {
    try fixture { _, sidebar, _ in
      let row = RadiusNativeTabRowView(item: .init(id: "pinned", kind: .pinnedTab,
        tabIds: [1], groupId: nil, title: "Pin", active: true, pinned: true, collapsed: false,
        frame: .init(x: 10, y: 40, width: 56, height: 34)))
      row.motionConfiguration = .radiusDefaults.respectingReducedMotion(true)
      let background = try XCTUnwrap(row.subviews.first { $0 is RadiusNativeTabSelectionSurface })
      sidebar.addSubview(row)
      row.selectionManagedExternally = true
      row.layoutSubtreeIfNeeded()
      XCTAssertTrue(background.superview === sidebar)
      XCTAssertEqual(background.frame, row.frame)
      XCTAssertEqual(background.layer?.zPosition, 0.25)
      XCTAssertEqual(try XCTUnwrap(background.layer?.sublayers).filter { !$0.isHidden }.count, 1,
        "The row owns the hover fill; the highlight owns the complete selection surface")
      XCTAssertTrue(row.isAccessibilitySelected(), "Semantic selection does not wait for animation")
      row.frame.origin.y += 40
      XCTAssertEqual(background.frame, row.frame)
      row.alphaValue = 0.5
      XCTAssertEqual(background.alphaValue, 0.5)
      row.isHidden = true
      XCTAssertTrue(background.isHidden)
      row.isHidden = false
      row.selectionManagedExternally = false
      XCTAssertTrue(background.superview === row, "Drag replicas/owners recover self-contained paint")
      XCTAssertFalse(background.isHidden)
      row.selectionManagedExternally = true
      row.removeFromSuperview()
      XCTAssertTrue(background.superview === row)
      XCTAssertFalse(sidebar.subviews.contains(background))
    }
  }

  func testClickSnapsSelectionToTheRowWithoutMovingRows() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 760),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let root = try XCTUnwrap(window.contentView)
    let source = NSView(frame: root.bounds)
    root.addSubview(source)
    let suite = "SelectionGlideTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    func state(_ active: Int, revision: Int) -> RadiusNativeBrowserShellState {
      .init(revision: revision, shellId: "selection-glide", activeTabId: active,
        tabs: (1...10).map { .init(tabId: $0, title: "Tab \($0)", url: "https://example.test/\($0)", active: $0 == active) })
    }
    let controller = RadiusNativeBrowserShellController(sourceView: source,
      state: state(1, revision: 1), intentDelivery: .legacyJSON { _ in },
      sidebarPreferenceStore: .init(defaults: defaults))
    controller.debugSetReducedMotion(false)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    root.layoutSubtreeIfNeeded()
    let original = try XCTUnwrap(controller.debugSelectionHighlightFrame)
    let scene = RadiusSidebarSceneBuilder.build(state: state(10, revision: 2), style: .sidebarBrowser)
    let last = try XCTUnwrap(scene.rows.first { $0.tabIds == [10] })
    let lastFrame = controller.debugRowFrameInRoot(for: last.id)
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let lastRow = try XCTUnwrap(descendants(root).compactMap { $0 as? RadiusNativeTabRowView }
      .first { $0.item.id == last.id })
    let point = lastRow.convert(.init(x: 50, y: lastRow.bounds.midY), to: nil)
    lastRow.reconcilePointerHover(at: point)
    XCTAssertEqual(lastRow.debugBackgroundOpacity, 1)
    let hoverColors = try XCTUnwrap(lastRow.debugBackgroundFillColors)
    XCTAssertTrue(hoverColors.allSatisfy { $0.alpha > 0 })
    let down = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: point,
      modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
      eventNumber: 1, clickCount: 1, pressure: 1))
    lastRow.mouseDown(with: down)
    XCTAssertEqual(lastRow.debugBackgroundOpacity, 1, "Clicking must retain hover until native selection arrives")
    XCTAssertEqual(controller.state.activeTabId, 1)
    controller.update(state: state(10, revision: 2), animated: true)
    root.layoutSubtreeIfNeeded()
    XCTAssertEqual(controller.state.activeTabId, 10)
    XCTAssertNotEqual(controller.debugSelectionHighlightFrame, original)
    let selection = try XCTUnwrap(descendants(root).first {
      $0.identifier?.rawValue == "radius.tab.selection-glide.document"
    })
    let destination = lastRow.selectionFrame(in: try XCTUnwrap(selection.superview))
    XCTAssertEqual(selection.frame, destination)
    XCTAssertEqual(lastRow.debugBackgroundFillColors, hoverColors,
      "The landed selection must have exactly the hover fill")
    let selectedSurface = try XCTUnwrap(selection as? RadiusNativeTabSelectionSurface)
    XCTAssertNil(selectedSurface.debugFillColors)
    XCTAssertFalse(try XCTUnwrap(selectedSurface.glassView).isHidden,
      "Native glass replaces covered hover pixels without another painted fill")
    XCTAssertEqual(controller.debugRowFrameInRoot(for: last.id), lastFrame)
    controller.detach()
  }
}

import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeChromeMaterialTests: XCTestCase {
  func testNavigationMaterialsFollowVisibleControlsAtEverySidebarWidth() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 420, height: 120),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let controls = RadiusNativeNavigationControlsView()
    controls.sidebarLayout = true
    let downloads = RadiusNativeDownloadsControlView()
    controls.downloadsControlView = downloads
    window.contentView?.addSubview(controls)
    let glasses = controls.subviews.compactMap { $0 as? RadiusNativeGlassEffectView }
    XCTAssertEqual(glasses.count, 2)
    let sidebar = try XCTUnwrap(glasses.first { $0.identifier?.rawValue == "radius.toolbar.sidebar-glass" })
    let navigation = try XCTUnwrap(glasses.first { $0.identifier?.rawValue == "radius.toolbar.navigation-glass" })
    for dark in [false, true] { for collapsed in [false, true] { for width: CGFloat in [180, 220, 360] {
      for showsDownloads in [false, true] {
        controls.frame = RadiusNativeSidebarBrowserGeometry.navigation(sidebarWidth: width)
        downloads.update(presentation: .init(visible: showsDownloads), dark: dark)
        controls.update(activeTab: .init(tabId: 1, title: "Page", canGoBack: true),
          sidebarCollapsed: collapsed, dark: dark)
        controls.layoutSubtreeIfNeeded()
        XCTAssertEqual(sidebar.frame, controls.debugSidebarFrame.insetBy(dx: 0, dy: 2))
        XCTAssertEqual(navigation.frame, controls.debugVisiblePageActionFrames.reduce(CGRect.null) { $0.union($1) }.insetBy(dx: 0, dy: 2))
        XCTAssertFalse(sidebar.frame.intersects(navigation.frame))
        XCTAssertEqual(navigation.cornerRadius, min(10, min(navigation.frame.width, navigation.frame.height) / 2))
        XCTAssertEqual(sidebar.cornerRadius, 10)
        XCTAssertEqual(controls.frame.minX + navigation.frame.minX,
          RadiusNativeSidebarBrowserGeometry.address(sidebarWidth: width).minX)
        XCTAssertTrue(glasses.elementsEqual(controls.subviews.compactMap { $0 as? RadiusNativeGlassEffectView }, by: { $0 === $1 }))
        let toggle = try XCTUnwrap(controls.subviews.compactMap { $0 as? NSButton }.first {
          $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar"
        })
        XCTAssertEqual(toggle.state, collapsed ? .off : .on)
        XCTAssertEqual(toggle.accessibilityValue() as? String, collapsed ? "Collapsed" : "Expanded")
        let point = controls.convert(.init(x: toggle.frame.midX, y: toggle.frame.midY), to: controls.superview)
        XCTAssertTrue(controls.hitTest(point) === toggle)
        for button in controls.subviews.compactMap({ $0 as? NSButton }) where !button.isHidden {
          XCTAssertFalse(button.isAccessibilityHidden(), "Hide decorative material, never its visible controls")
        }
        for glass in glasses { XCTAssertNil(glass.hitTest(.zero)); XCTAssertTrue(glass.isAccessibilityHidden()) }
        if #available(macOS 26.0, *) {
          let native = try XCTUnwrap(sidebar.effectView as? NSGlassEffectView)
          XCTAssertNil(native.tintColor, "Sidebar glass stays neutral in both toggle states")
        }
      }
    } } }
    controls.sidebarLayout = false
    controls.compactSplit = true
    controls.update(activeTab: nil, sidebarCollapsed: true, dark: false, showsSidebarToggle: false)
    controls.layoutSubtreeIfNeeded()
    XCTAssertTrue(sidebar.isHidden)
    XCTAssertEqual(navigation.frame, controls.debugVisiblePageActionFrames.reduce(CGRect.null) { $0.union($1) })
    XCTAssertFalse(window.isVisible)
  }

  func testSplitMaterialKeepsTheButtonAboveItAndDispatchesTheSameAnchor() throws {
    let control = RadiusNativeSplitControlView(frame: .init(x: 0, y: 0, width: 28, height: 28))
    let glass = try XCTUnwrap(control.subviews.compactMap { $0 as? RadiusNativeGlassEffectView }.first)
    let button = try XCTUnwrap(control.subviews.compactMap { $0 as? NSButton }.first)
    var anchor: NSView?
    control.onOpenMenu = { anchor = $0 }
    control.update(dark: true, enabled: true)
    control.layoutSubtreeIfNeeded()
    XCTAssertEqual(glass.frame, button.frame)
    XCTAssertEqual(glass.cornerRadius, button.layer?.cornerRadius)
    XCTAssertTrue(control.subviews.last === button)
    control.debugPerformOpenMenu()
    XCTAssertTrue(anchor === button)
    anchor = nil
    control.update(dark: false, enabled: false)
    control.debugPerformOpenMenu()
    XCTAssertNil(anchor)
    XCTAssertNil(glass.hitTest(.zero))
  }

  func testAddressGlassPreservesActivationActionsAndVisibility() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 420, height: 120),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let root = try XCTUnwrap(window.contentView)
    let surface = RadiusNativeURLBarSurfaceView(frame: .zero)
    let activation = RadiusNativeOmniboxActivationView(frame: .zero)
    let split = RadiusNativeSplitControlView(frame: .zero)
    root.addSubview(surface)
    let glass = try XCTUnwrap(surface.subviews.first as? RadiusNativeGlassEffectView)
    let button = try XCTUnwrap(split.subviews.compactMap { $0 as? RadiusNativeURLBarActionButton }.first)
    var flags = RadiusNativeURLBarVisibility(sidebar: true)
    func update(width: CGFloat = 350, dark: Bool = false, privateBrowsing: Bool = false) {
      surface.update(root: root, frameInRoot: .init(x: 10, y: 10, width: width, height: 36),
        target: .init(tabID: 7, cellID: nil), theme: .init(dark: dark, privateBrowsing: privateBrowsing),
        flags: flags, shortcutsEnabled: true, activation: activation,
        actions: [.init(kind: .split, view: split,
          frameInRoot: .init(x: width - 22, y: 14, width: 28, height: 28))], textTrailingReserve: 40)
      split.update(dark: dark, enabled: true)
      surface.layoutSubtreeIfNeeded()
    }
    for width: CGFloat in [180, 350] { for dark in [false, true] {
      update(width: width, dark: dark)
      XCTAssertEqual(glass.frame, surface.bounds)
      XCTAssertEqual(glass.layer?.opacity, 1)
      XCTAssertNil(glass.hitTest(.zero))
      XCTAssertTrue(glass.isAccessibilityHidden())
      XCTAssertTrue(surface.subviews.first === glass)
      XCTAssertFalse(surface.accessibilityChildren()?.contains { ($0 as? NSView) === glass } ?? true)
      XCTAssertTrue(surface.hitTest(surface.convert(.init(x: 15, y: 18), to: root)) === activation)
      let actionPoint = button.convert(.init(x: button.bounds.midX, y: button.bounds.midY), to: root)
      XCTAssertTrue(surface.hitTest(actionPoint) === button)
      XCTAssertTrue(surface.allowsAction(.split, identity: try XCTUnwrap(surface.identity(for: .split))))
      surface.setSplitMenuOpen(true)
      XCTAssertEqual(button.accessibilityValue() as? String, "Menu open")
      surface.setSplitMenuOpen(false)
      XCTAssertEqual(button.accessibilityValue() as? String, "Menu closed")
      if #available(macOS 26.0, *) {
        let native = try XCTUnwrap(glass.effectView as? NSGlassEffectView)
        XCTAssertEqual(native.cornerRadius, 10)
        XCTAssertNil(native.tintColor)
      }
    } }
    update(privateBrowsing: true)
    XCTAssertEqual(glass.appearance?.name, .darkAqua)
    glass.applyEnvironment(reduceTransparency: true, increaseContrast: false)
    XCTAssertTrue(glass.usesOpaqueFallback)
    flags.sidebar = false
    update()
    XCTAssertEqual(glass.layer?.opacity, 0)
    flags.editorActive = true
    update()
    XCTAssertTrue(surface.isHidden)
    XCTAssertFalse(surface.allowsActivation(identity: surface.boundIdentity))
    XCTAssertNil(surface.hitTest(.init(x: 20, y: 20)))
  }

  func testLiveToolbarMaterialsInBothToggleStates() throws {
    let env = ProcessInfo.processInfo.environment
    guard let displayID = env["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
      let output = env["RADIUS_SELECTION_COLOR_ARTIFACTS"] else {
      throw XCTSkip("Requires an owned virtual display and output directory")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSWindow(contentRect: .init(x: screen.frame.minX + 60, y: screen.frame.minY + 60,
      width: 380, height: 180), styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let root = try XCTUnwrap(window.contentView)
    root.wantsLayer = true
    let controls = [130.0, 50.0].map { y in
      let navigation = RadiusNativeNavigationControlsView(frame: .init(x: 24, y: y, width: 240, height: 28))
      navigation.sidebarLayout = true
      root.addSubview(navigation)
      return navigation
    }
    let split = RadiusNativeSplitControlView(frame: .init(x: 310, y: 130, width: 28, height: 28))
    root.addSubview(split)
    window.orderFront(nil)
    for dark in [false, true] {
      window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
      root.layer?.backgroundColor = NSColor(calibratedWhite: dark ? 0.16 : 0.9, alpha: 1).cgColor
      for (index, navigation) in controls.enumerated() {
        navigation.update(activeTab: .init(tabId: 1, title: "Page", canGoBack: true, canGoForward: true),
          sidebarCollapsed: index == 1, dark: dark)
      }
      split.update(dark: dark, enabled: true)
      root.layoutSubtreeIfNeeded(); root.displayIfNeeded(); CATransaction.flush()
      RunLoop.current.run(until: Date().addingTimeInterval(0.1))
      try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
      let path = URL(fileURLWithPath: output).appendingPathComponent("controls-\(dark ? "dark" : "light").png")
      let capture = Process()
      capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
      capture.arguments = ["-x", "-o", "-l", String(window.windowNumber), path.path]
      try capture.run(); capture.waitUntilExit()
      XCTAssertEqual(capture.terminationStatus, 0)
    }
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }

  func testGroupIsShallowAndRespondsToAccessibilityWithoutASecondBackdrop() {
    let group = RadiusNativeGroupSurfaceView(frame: .init(x: 0, y: 0, width: 220, height: 180))
    for dark in [false, true] {
      group.configure(dark: dark, appearance: .radiusDefaults, cornerRadius: 20)
      group.applyEnvironment(reduceTransparency: false, increaseContrast: false)
      XCTAssertLessThan(group.layer?.backgroundColor?.alpha ?? 1, 0.25)
      XCTAssertEqual(group.layer?.borderWidth, 0.5)
      XCTAssertEqual(group.layer?.shadowOpacity, 0)
      XCTAssertTrue(group.subviews.isEmpty)
      XCTAssertNil(group.hitTest(.zero))
      for (reduce, contrast) in [(true, false), (false, true)] {
        group.applyEnvironment(reduceTransparency: reduce, increaseContrast: contrast)
        XCTAssertEqual(group.layer?.backgroundColor?.alpha, 1)
        XCTAssertEqual(group.layer?.borderWidth, contrast ? 1 : 0.5)
      }
    }
  }
}

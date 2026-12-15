import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeUpdateControlTests: XCTestCase {
  func testFooterFitsUpdateDownloadsAndCenteredSpacesAtEverySupportedWidth() {
    for width: CGFloat in [180, 220, 299, 300, 320, 600] {
      for downloads in [false, true] {
        let footer = RadiusNativeSpacesLayout.footer(width: width, height: 700,
          addSpaceVisible: true, updateVisible: true, downloadsVisible: downloads)
        XCTAssertEqual(footer.spaces.midX, width / 2)
        XCTAssertEqual(footer.update.minX, 8)
        XCTAssertEqual(footer.update.maxY, 692)
        XCTAssertEqual(footer.update.width, 32)
        XCTAssertGreaterThanOrEqual(footer.spaces.width, 24)
        let controls = [footer.update, footer.spaces, footer.addSpace]
        for (index, frame) in controls.enumerated() {
          XCTAssertTrue(CGRect(x: 0, y: 0, width: width, height: 700).contains(frame))
          for other in controls.dropFirst(index + 1) { XCTAssertFalse(frame.intersects(other)) }
        }
      }
    }
  }

  func testCircleHasEqualEdgeClearanceAndMirrorsPlusAtEverySidebarWidth() throws {
    for width: CGFloat in [180, 181, 220, 299, 300, 320, 600] {
      for height: CGFloat in [320, 700] {
        for downloads in [false, true] {
          let footer = RadiusNativeSpacesLayout.footer(width: width, height: height,
            addSpaceVisible: true, updateVisible: true, downloadsVisible: downloads)
          let control = RadiusNativeUpdateControlView(frame: footer.update)
          control.update(presentation: .init(visible: true), dark: false)
          control.layoutSubtreeIfNeeded()
          let button = try XCTUnwrap(control.subviews.compactMap { $0 as? NSButton }.first)
          let circle = button.frame.offsetBy(dx: footer.update.minX, dy: footer.update.minY)
          XCTAssertEqual(circle.minX, 12)
          XCTAssertEqual(height - circle.maxY, circle.minX)
          XCTAssertEqual(circle.midX, 24)
          XCTAssertEqual(width - footer.addSpace.midX, circle.midX)
          XCTAssertEqual(circle.midY, footer.addSpace.midY)
          XCTAssertEqual(circle.midY, footer.spaces.midY)
          XCTAssertEqual(footer.spaces.midX, width / 2)
          if downloads { XCTAssertEqual(circle.midY, footer.downloads.midY) }
        }
      }
    }
  }

  func testControlIsAlwaysCircularAndIconOnlyAndDispatchesOnlyWhenVisibleAndIdle() throws {
    for dark in [false, true] {
      let view = RadiusNativeUpdateControlView(frame: CGRect(x: 0, y: 0, width: 76, height: 32))
      let button = try XCTUnwrap(view.subviews.compactMap { $0 as? NSButton }.first)
      var clicks = 0
      view.onActivate = { clicks += 1 }
      view.update(presentation: .init(visible: true, label: "Restart", tooltip: "Restart to install update"), dark: dark)
      view.layoutSubtreeIfNeeded()
      XCTAssertEqual(button.attributedTitle.string, "")
      XCTAssertEqual(button.imagePosition, .imageOnly)
      XCTAssertNotNil(button.image)
      XCTAssertEqual(button.accessibilityIdentifier(), "radius.native-shell.update")
      XCTAssertEqual(button.accessibilityLabel(), "Restart to install update")
      XCTAssertTrue(view.bounds.contains(button.frame))
      button.performClick(nil)
      XCTAssertEqual(clicks, 1)
      for width: CGFloat in [24, 28, 32, 76, 120] {
        for label in ["Update", "Restart"] {
          view.setFrameSize(CGSize(width: width, height: 32))
          view.update(presentation: .init(visible: true, label: label), dark: dark)
          view.layoutSubtreeIfNeeded()
          XCTAssertEqual(button.attributedTitle.string, "")
          XCTAssertEqual(button.imagePosition, .imageOnly)
          XCTAssertNotNil(button.image)
          XCTAssertEqual(button.frame.width, 24)
          XCTAssertEqual(button.frame.height, 24)
          XCTAssertEqual(button.frame.midX, view.bounds.midX)
          XCTAssertEqual(button.frame.midY, view.bounds.midY)
          XCTAssertEqual(button.layer?.cornerRadius, 12)
        }
      }
      view.update(presentation: .init(visible: true, busy: true), dark: dark)
      XCTAssertFalse(button.isEnabled)
      let spinner = try XCTUnwrap(view.subviews.compactMap { $0 as? NSProgressIndicator }.first)
      XCTAssertEqual(spinner.frame.size, CGSize(width: 14, height: 14))
      XCTAssertEqual(spinner.frame.midX, button.frame.midX)
      XCTAssertEqual(spinner.frame.midY, button.frame.midY)
      button.performClick(nil)
      XCTAssertEqual(clicks, 1)
      view.update(presentation: .init(), dark: dark)
      XCTAssertTrue(view.isHidden)
      button.performClick(nil)
      XCTAssertEqual(clicks, 1)
    }
  }

  func testPresentationAndCommandSurviveWireRoundTrip() throws {
    let state = RadiusNativeBrowserShellState(shellId: "update-test",
      updatePresentation: .init(visible: true, label: "Restart", tooltip: "Restart to install update"))
    let decoded = try JSONDecoder().decode(RadiusNativeBrowserShellState.self, from: JSONEncoder().encode(state))
    XCTAssertEqual(decoded.updatePresentation, state.updatePresentation)
    XCTAssertEqual(RadiusNativeShellIntent.runUpdate.action, .runUpdate)
    XCTAssertNil(RadiusNativeShellIntent.runUpdate.targetTabId)
    let missing = try JSONDecoder().decode(RadiusNativeBrowserShellState.self, from: Data("{\"shellId\":\"empty\"}".utf8))
    XCTAssertFalse(missing.updatePresentation.visible)
  }

  func testNativeFooterPublishesUpdateIntentAndRespondsToStateChanges() throws {
    guard let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) else {
      throw XCTSkip("Run under macos-virtual-display-lab for native footer UI verification")
    }
    let screen = try XCTUnwrap(NSScreen.screens.first {
      ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
    })
    let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let window = NSPanel(contentRect: CGRect(x: screen.frame.minX + 40, y: screen.frame.minY + 40,
      width: 900, height: 700), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    XCTAssertTrue(screen.frame.contains(window.frame))
    let source = NSView(frame: window.contentView!.bounds)
    window.contentView!.addSubview(source)
    func state(_ visible: Bool, dark: Bool = false) -> RadiusNativeBrowserShellState {
      .init(revision: visible ? 1 : 2, shellId: "footer-update",
        spaces: [.init(id: "one", name: "One", color: "#7AAEF2", active: true),
          .init(id: "two", name: "Two", color: "#cccccc", active: false)],
        spaceCreation: .init(profileId: "one", profiles: [.init(id: "one", name: "Default")]),
        dark: dark, sidebarWidth: 320,
        downloadsPresentation: .init(visible: true),
        updatePresentation: .init(visible: visible, tooltip: "Update button preview"))
    }
    var intents: [[String: Any]] = []
    let suite = "RadiusNativeUpdateControlTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state(true),
      intentHandler: { intents.append($0) },
      sidebarPreferenceStore: RadiusNativeSidebarPreferenceStore(defaults: defaults))
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    controller.updateAppUpdate(.init(visible: true, enabled: true, tooltip: "Update button preview"))
    window.orderFront(nil)
    window.contentView!.layoutSubtreeIfNeeded()
    func updateControl(in view: NSView) -> RadiusNativeAppUpdateControl? {
      if let control = view as? RadiusNativeAppUpdateControl { return control }
      return view.subviews.lazy.compactMap { updateControl(in: $0) }.first
    }
    func downloadsControl(in view: NSView) -> RadiusNativeDownloadsControlView? {
      if let control = view as? RadiusNativeDownloadsControlView { return control }
      return view.subviews.lazy.compactMap { downloadsControl(in: $0) }.first
    }
    let downloads = try XCTUnwrap(downloadsControl(in: window.contentView!))
    let navigation = try XCTUnwrap(downloads.superview as? RadiusNativeNavigationControlsView)
    XCTAssertFalse(downloads.isHiddenOrHasHiddenAncestor)
    XCTAssertEqual(downloads.frame.size, CGSize(width: 32, height: 32))
    XCTAssertEqual(downloads.frame.maxX + RadiusNativeNavigationChromeGeometry.gap, navigation.debugSidebarFrame.minX)
    let downloadsFrame = downloads.frame
    let control = try XCTUnwrap(updateControl(in: window.contentView!))
    XCTAssertFalse(control.isHidden)
    XCTAssertGreaterThan(control.frame.width, 0)
    XCTAssertTrue(control.superview!.bounds.contains(control.frame))
    let updateFrame = control.frame
    let button = control.button
    let updateButtonSize = button.frame.size
    XCTAssertEqual(control.frame.width, 32)
    XCTAssertEqual(button.frame.size, CGSize(width: 24, height: 24))
    XCTAssertEqual(button.attributedTitle.string, "")
    XCTAssertEqual(button.imagePosition, .imageOnly)
    XCTAssertNotNil(button.image)
    let sidebar = try XCTUnwrap(control.superview)
    let plus = try XCTUnwrap(sidebar.subviews.compactMap { $0 as? NSButton }.first {
      $0.accessibilityIdentifier() == "radius.native-shell.add-space"
    })
    XCTAssertFalse(plus.isHidden)
    XCTAssertEqual(plus.frame.size, CGSize(width: 24, height: 24))
    XCTAssertEqual(plus.frame.maxX, 318)
    XCTAssertFalse(sidebar.subviews.contains { $0.accessibilityIdentifier() == "radius.native-shell.tab-search" })
    let circle = control.convert(button.frame, to: sidebar)
    XCTAssertEqual(circle.minX, 12)
    XCTAssertEqual(sidebar.bounds.maxY - circle.maxY, 12)
    XCTAssertEqual(circle.midY, plus.frame.midY)
    button.performClick(nil)
    XCTAssertEqual(intents.filter { $0["action"] as? String == "run-app-update" }.count, 1)
    XCTAssertEqual(intents.last?["updateAction"] as? String, "download-update")
    if let directory = ProcessInfo.processInfo.environment["RADIUS_UPDATE_EVIDENCE_DIR"] {
      try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
      for dark in [false, true] { for updating in [false, true] {
        controller.update(state: state(updating, dark: dark), animated: false)
        controller.updateAppUpdate(.init(visible: updating, enabled: true))
        let prefix = updating ? "update" : "downloads"
        let sidebar = try XCTUnwrap(control.superview)
        sidebar.layoutSubtreeIfNeeded(); sidebar.displayIfNeeded()
        let bitmap = try XCTUnwrap(sidebar.bitmapImageRepForCachingDisplay(in: sidebar.bounds))
        sidebar.cacheDisplay(in: sidebar.bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(
          to: URL(fileURLWithPath: directory).appendingPathComponent("\(prefix)-\(dark ? "dark" : "light").png"))
        let footerBounds = CGRect(x: 0, y: sidebar.bounds.maxY - 56, width: sidebar.bounds.width, height: 56)
        let footerBitmap = try XCTUnwrap(sidebar.bitmapImageRepForCachingDisplay(in: footerBounds))
        sidebar.cacheDisplay(in: footerBounds, to: footerBitmap)
        try XCTUnwrap(footerBitmap.representation(using: .png, properties: [:])).write(
          to: URL(fileURLWithPath: directory).appendingPathComponent("\(prefix)-crop-\(dark ? "dark" : "light").png"))
      } }
    }
    controller.update(state: state(false), animated: false)
    controller.updateAppUpdate(.init())
    XCTAssertTrue(control.isHidden)
    XCTAssertFalse(downloads.isHiddenOrHasHiddenAncestor)
    XCTAssertEqual(downloads.frame, downloadsFrame)
    XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
  }
}

import AppKit
import QuartzCore
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSidebarBrowserTests: XCTestCase {
  private final class PointerWindow: NSWindow {
    var testPointer: NSPoint?
    override var mouseLocationOutsideOfEventStream: NSPoint {
      testPointer ?? super.mouseLocationOutsideOfEventStream
    }
  }

  private final class Canvas: NSView {
    var dark = false
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
      NSColor(calibratedWhite: dark ? 0.12 : 0.96, alpha: 1).setFill(); bounds.fill()
      NSColor(calibratedWhite: dark ? 0.22 : 0.88, alpha: 1).setFill()
      CGRect(x: 0, y: 0, width: 290, height: bounds.height).fill()
      let title = "Example page — full-height content"
      title.draw(at: CGPoint(x: 350, y: 45), withAttributes: [.font: NSFont.systemFont(ofSize: 21),
        .foregroundColor: dark ? NSColor.white : NSColor.labelColor])
    }
  }
  private func withController(dark: Bool = false, sidebarWidth: Double = 290, pagePopup: Bool = false,
    onIntent: @escaping ([String: Any]) -> Void = { _ in },
    _ body: (RadiusNativeBrowserShellController, Canvas, PointerWindow, () -> RadiusNativeBrowserGeometry?) throws -> Void) throws {
    let window = PointerWindow(contentRect: .init(x: 0, y: 0, width: 1200, height: 760),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let canvas = Canvas(frame: .init(x: 0, y: 0, width: 1200, height: 760)); canvas.dark = dark
    window.contentView = canvas
    let source = NSView(frame: canvas.bounds); canvas.addSubview(source)
    let suite = "SidebarBrowserTests.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    let state = RadiusNativeBrowserShellState(revision: 1, nativeLayoutRevision: 3,
      shellId: "sidebar-browser-test", dark: dark, pagePopup: pagePopup, activeTabId: 11, sidebarWidth: sidebarWidth,
      singlePaneLayout: .init(enabled: true, targetWebContentsId: 11, bookmarksVisible: true,
        extensionToolbarVisible: true, extensionActions: [.init(extensionId: "owned-extension", title: "Test Extension")],
         bookmarkActionVisible: true, siteMenuVisible: true),
      addressBarPresentation: .init(tabId: 11, url: "https://example.test/"),
      nativeSplitControlEnabled: !pagePopup,
      tabs: [.init(tabId: 11, title: "Example", url: "https://example.test/", active: true),
        .init(tabId: 12, title: "Documentation", url: "https://docs.example.test/")],
      splitLayout: .init(slots: [.init(id: "one", root: .leaf(id: "cell", tabId: 11))], activeSlotId: "one"))
    var geometry: RadiusNativeBrowserGeometry?
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: state,
      intentHandler: { onIntent($0) }, geometryHandler: { geometry = $0 },
      sidebarPreferenceStore: .init(defaults: defaults))
    XCTAssertTrue(controller.attach()); defer { controller.detach() }
    canvas.layoutSubtreeIfNeeded()
    try body(controller, canvas, window, { geometry })
    XCTAssertFalse(window.isVisible, "Fixture never paints on the user's desktop")
  }

  func testCompactPopupKeepsNativeOriginAndContentWithoutSidebar() throws {
    for dark in [false, true] {
      try withController(dark: dark, pagePopup: true) { controller, canvas, _, readGeometry in
        let geometry = try XCTUnwrap(readGeometry())
        XCTAssertEqual(geometry.browserCardFrame?.x, 0)
        XCTAssertEqual(geometry.browserCardFrame?.y, 0)
        XCTAssertEqual(geometry.browserCardFrame?.width, canvas.bounds.width)
        XCTAssertEqual(geometry.browserCardFrame?.height, canvas.bounds.height)
        XCTAssertEqual(geometry.viewportRect?.x, 0)
        XCTAssertEqual(geometry.viewportRect?.y, 34)
        XCTAssertEqual(geometry.viewportRect?.width, canvas.bounds.width)
        let address = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.address" })
        XCTAssertFalse(address.isHiddenOrHasHiddenAncestor)
        for id in ["navigate-back", "navigate-forward", "reload", "bookmark", "split"] {
          XCTAssertFalse(descendants(canvas).contains {
            $0.accessibilityIdentifier() == "radius.toolbar.\(id)" && !$0.isHiddenOrHasHiddenAncestor
          }, "Popup must not expose browser-only \(id)")
        }
        let site = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.site-settings" })
        XCTAssertFalse(site.isHiddenOrHasHiddenAncestor)
        XCTAssertEqual(site.layer?.opacity ?? 1, 1)
        XCTAssertEqual(site.convert(site.bounds, to: canvas).minX, 7, accuracy: 0.01)
        let siteOwner = try XCTUnwrap(site.superview as? RadiusNativeSiteControlView)
        var presses = 0
        siteOwner.onOpenMenu = { anchor in
          presses += 1
          XCTAssertTrue(anchor === site)
        }
        siteOwner.debugPerformOpenMenu()
        XCTAssertEqual(presses, 1, "The leading icon must retain native button dispatch")
        let glass = try XCTUnwrap(descendants(canvas).first { $0.identifier?.rawValue == "radius.toolbar.url-glass" })
        XCTAssertEqual(glass.layer?.opacity, 0, "Popup origin is flat, not a browser glass pill")
        XCTAssertEqual(controller.state.addressBarPresentation.url, "https://example.test/")
        XCTAssertTrue(controller.state.pagePopup)
        XCTAssertFalse(controller.state.nativeSplitControlEnabled)
        XCTAssertFalse(descendants(canvas).contains { $0 is RadiusNativePaneBackingView })
        try image(canvas, name: dark ? "compact-popup-dark" : "compact-popup")
      }
    }
  }

  func testSinglePageHasNoHeaderAndSidebarAddressIsInteractive() throws {
    try withController { controller, canvas, _, readGeometry in
      let geometry = try XCTUnwrap(readGeometry())
      XCTAssertNil(geometry.toolbarFrame)
      XCTAssertEqual(controller.debugSplitTitleHeaderCount, 0)
      XCTAssertNil(geometry.bookmarksFrame)
      XCTAssertEqual(geometry.viewportRect, geometry.browserCardFrame)
      XCTAssertEqual(geometry.viewportRect?.width, geometry.browserCardFrame?.width)
      XCTAssertEqual(controller.debugSidebarAddressFrame, CGRect(x: 8, y: 46, width: 280, height: 36))
      let address = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.address" })
      XCTAssertFalse(address.isHidden)
      let controls = descendants(canvas).filter { $0.accessibilityLabel() == "Copy Link" }
      XCTAssertEqual(controls.count, 1)
      let copy = try XCTUnwrap(controls.first)
      let center = copy.convert(CGPoint(x: 12, y: 12), to: canvas)
      let root = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.native-shell.root" })
      let hit = root.hitTest(center)
      XCTAssertTrue(hit === copy, "Expected Copy Link; got \(String(describing: hit)), point \(center)")
      XCTAssertEqual(controller.debugSidebarPageActionPresentation?.extensionActions.count, 1)
      try image(canvas, name: "single-page")
    }
  }

  func testEmptyFavoritesHaveNeitherHintNorReservedSpace() throws {
    try withController { controller, canvas, _, _ in
      let views = descendants(canvas)
      XCTAssertFalse(views.contains { $0.accessibilityLabel()?.contains("Drag a tab here to pin") == true })
      XCTAssertFalse(views.compactMap { $0 as? NSTextField }.contains { $0.stringValue == "Drag to add Favorites" })
      let scene = RadiusSidebarSceneBuilder.build(state: controller.state, style: .sidebarBrowser)
      XCTAssertTrue(scene.pinnedRows.isEmpty)
      XCTAssertEqual(scene.projectsHeaderTop, 92, "Projects follow the address header with only the normal four-point gap")
    }
  }

  func testAddProjectHeaderUsesPlusCircleAndPreservesNativeControl() throws {
    for dark in [false, true] {
      for width in [220.0, 290, 360] {
        var intents: [[String: Any]] = []
        try withController(dark: dark, sidebarWidth: width, onIntent: { intents.append($0) }) {
          controller, canvas, window, _ in
          controller.debugSetReducedMotion(true)
          let add = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.add-project"
          } as? NSButton)
          let expectedIcon = try XCTUnwrap(NSImage(systemSymbolName: "plus.circle",
            accessibilityDescription: "Add project"))
          XCTAssertEqual(try XCTUnwrap(add.image?.tiffRepresentation),
            try XCTUnwrap(expectedIcon.tiffRepresentation))
          XCTAssertEqual(add.accessibilityLabel(), "Add project")
          XCTAssertEqual(RadiusNativeTooltip.content(for: add)?.title, "Add project")
          XCTAssertEqual(add.imagePosition, .imageOnly)
          XCTAssertEqual(add.frame.size, CGSize(width: 22, height: 22))
          let header = try XCTUnwrap(add.superview)
          for x in [add.frame.minX + 0.5, add.frame.midX, add.frame.maxX - 0.5] {
            for y in [add.frame.minY + 0.5, add.frame.midY, add.frame.maxY - 0.5] {
              XCTAssertTrue(header.hitTest(header.convert(CGPoint(x: x, y: y), to: header.superview)) === add)
            }
          }
          XCTAssertTrue(window.makeFirstResponder(add))
          XCTAssertTrue(window.firstResponder === add)
          add.performClick(nil)
          XCTAssertEqual(intents.filter { $0["action"] as? String == "add-project" }.count, 1)
          XCTAssertFalse(add.isEnabled, "Pending project creation still prevents duplicate commands")
        }
      }
    }
  }

  func testProjectsDisclosureStaysBesideLabelWithoutMovingEitherHitTarget() throws {
    for dark in [false, true] {
      for width in [220.0, 290, 360] {
        try withController(dark: dark, sidebarWidth: width) { controller, canvas, _, _ in
          controller.debugSetReducedMotion(true)
          let toggle = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.projects-toggle"
          } as? NSButton)
          let add = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.native-shell.add-project"
          } as? NSButton)
          let header = try XCTUnwrap(toggle.superview)
          let cell = try XCTUnwrap(toggle.cell as? RadiusNativeProjectsToggleCell)
          let toggleFrame = toggle.frame, addFrame = add.frame
          let titleX = cell.titleRect(forBounds: toggle.bounds).minX
          for inset in [false, true] {
            if inset {
              XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
              XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
            }
            for collapsed in [false, true] {
              if collapsed { toggle.performClick(nil) }
              for hovered in [false, true] {
                if hovered { header.mouseEntered(with: NSEvent()) }
                else { header.mouseExited(with: NSEvent()) }
                header.layoutSubtreeIfNeeded()
                XCTAssertEqual(toggle.frame, toggleFrame)
                XCTAssertEqual(add.frame, addFrame)
                XCTAssertEqual(cell.titleRect(forBounds: toggle.bounds).minX, titleX)
                XCTAssertEqual(toggle.image != nil, hovered)
                XCTAssertEqual(toggle.accessibilityLabel(), collapsed ? "Expand projects" : "Collapse projects")
                if toggle.image != nil {
                  let original = cell.imageRect(forBounds: toggle.bounds)
                  let arrow = cell.disclosureFrame(original, in: toggle.bounds)
                  let title = cell.titleRect(forBounds: toggle.bounds)
                  let titleRight = title.minX + cell.attributedTitle.size().width
                  XCTAssertGreaterThanOrEqual(arrow.minX - titleRight, 4)
                  XCTAssertLessThan(arrow.minX - titleRight, 5)
                  XCTAssertEqual(arrow.minY, original.minY, "Keep the native optical baseline")
                  XCTAssertLessThan(arrow.maxX, 90, "Disclosure must not follow the sidebar's right edge")
                  let point = toggle.convert(CGPoint(x: arrow.midX, y: arrow.midY), to: header)
                  XCTAssertTrue(header.hitTest(header.convert(point, to: header.superview)) === toggle)
                }
              }
              if collapsed { toggle.performClick(nil) }
            }
          }
          if width == 290 {
            header.mouseEntered(with: NSEvent()); header.layoutSubtreeIfNeeded()
            try image(canvas, name: dark ? "projects-disclosure-dark" : "projects-disclosure-light")
          }
        }
      }
    }
  }

  func testProjectsDisclosureFollowsWindowPointerWithoutTrackingEvents() throws {
    try withController { controller, canvas, window, _ in
      let toggle = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.projects-toggle"
      } as? NSButton)
      let add = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.add-project"
      } as? NSButton)
      @MainActor func move(to view: NSView) throws {
        let point = view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: nil)
        window.testPointer = point
        let event = try XCTUnwrap(NSEvent.mouseEvent(with: .mouseMoved, location: point,
          modifierFlags: [], timestamp: 1, windowNumber: window.windowNumber, context: nil,
          eventNumber: 1, clickCount: 0, pressure: 0))
        _ = controller.handleSidebarOverlayEvent(event)
      }
      XCTAssertFalse(window.isKeyWindow)
      XCTAssertNil(toggle.image)
      try move(to: toggle)
      XCTAssertNotNil(toggle.image, "Hover must reveal disclosure without a key-window tracking event")
      try move(to: add)
      XCTAssertNotNil(toggle.image, "Moving between header controls must retain disclosure")
      try move(to: canvas)
      XCTAssertNil(toggle.image, "Moving outside must clear hover even if mouseExited was missed")
      for label in ["Expand projects", "Collapse projects"] {
        try move(to: toggle)
        toggle.performClick(nil)
        XCTAssertEqual(toggle.accessibilityLabel(), label)
        XCTAssertNotNil(toggle.image)
        try move(to: canvas)
        XCTAssertNil(toggle.image, "Clicking Projects must not keep the disclosure visible after pointer exit")
      }
    }
  }

  func testProjectsDisclosureFollowsKeyboardFocusOutsideHeader() throws {
    try withController { _, canvas, window, _ in
      let toggle = try XCTUnwrap(descendants(canvas).first {
        $0.accessibilityIdentifier() == "radius.native-shell.projects-toggle"
      } as? NSButton)
      let header = try XCTUnwrap(toggle.superview)
      for (label, symbol) in [("Collapse projects", "chevron.down"), ("Expand projects", "chevron.right")] {
        header.mouseExited(with: NSEvent())
        XCTAssertNil(toggle.image)
        XCTAssertTrue(window.makeFirstResponder(toggle))
        header.mouseExited(with: NSEvent())
        XCTAssertEqual(toggle.accessibilityLabel(), label)
        let expected = try XCTUnwrap(NSImage(systemSymbolName: symbol, accessibilityDescription: label))
        XCTAssertEqual(try XCTUnwrap(toggle.image?.tiffRepresentation), try XCTUnwrap(expected.tiffRepresentation))
        XCTAssertTrue(window.makeFirstResponder(nil))
        XCTAssertNil(toggle.image)
        toggle.performClick(nil)
      }
    }
  }

  func testCenteredPalettePointerHitsActionsThroughTheWholeShell() throws {
    for (action, commandHeld) in [
      ("new-terminal", false), ("new-chat", false),
      ("new-terminal", true), ("new-chat", true),
    ] {
      try withController { controller, canvas, window, readGeometry in
        let page = NSView(frame: try XCTUnwrap(readGeometry()?.viewportRect).cgRect)
        page.wantsLayer = true
        page.layer?.zPosition = 1000
        canvas.addSubview(page, positioned: .above, relativeTo: nil)
        let higherOverlay = NSView(frame: .zero)
        higherOverlay.wantsLayer = true
        higherOverlay.layer?.zPosition = 3000
        canvas.addSubview(higherOverlay, positioned: .above, relativeTo: nil)
        var responses: [RadiusNativeOmniboxResponse] = []
        XCTAssertTrue(controller.showOmnibox(
          request: .init(promptId: "action", targetTabId: 11,
            sourceNativeLayoutRevision: 3, anchorRect: .init(x: 0, y: 0, width: 1, height: 1),
            initialValue: "", suggestions: [
              .init(id: "terminal", title: "New Terminal", paletteAction: "new-terminal", type: "radius-action"),
              .init(id: "chat", title: "New Chat", paletteAction: "new-chat", type: "radius-action"),
            ]), inputHandler: { _ in }, resolveHandler: { responses.append($0) }))
        canvas.layoutSubtreeIfNeeded()
        let id = action == "new-terminal" ? "terminal" : "chat"
        let row = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.omnibar.suggestion.\(id)"
        })
        let point = row.convert(CGPoint(x: row.bounds.midX, y: row.bounds.midY), to: canvas)
        XCTAssertTrue(canvas.hitTest(canvas.convert(point, to: canvas.superview)) === row)
        // Match ContentView's native-view sync, which brings the guest to the
        // last NSView sibling while leaving its painted z-position at 1000.
        canvas.addSubview(page, positioned: .above, relativeTo: nil)
        XCTAssertTrue(canvas.hitTest(canvas.convert(point, to: canvas.superview)) === page,
          "Fixture must reproduce the visible-but-unclickable palette")
        let event = try XCTUnwrap(NSEvent.mouseEvent(
          with: .leftMouseDown, location: canvas.convert(point, to: nil),
          modifierFlags: commandHeld ? [.command] : [],
          timestamp: 1, windowNumber: window.windowNumber, context: nil,
          eventNumber: 1, clickCount: 1, pressure: 1))
        let editor = try XCTUnwrap(descendants(canvas).compactMap {
          $0 as? RadiusNativeOmniboxEditorView
        }.first)
        XCTAssertTrue(event.window === window, "Synthetic event must belong to the unshown test window")
        XCTAssertTrue(editor.preparePointerEventForDispatch(event) === event)
        let hit = canvas.hitTest(canvas.convert(point, to: canvas.superview))
        XCTAssertTrue(hit === row, "Expected action row; got \(String(describing: hit))")
        XCTAssertTrue(canvas.subviews.last === higherOverlay, "Do not cover higher native dialogs")
        hit?.mouseDown(with: event)
        XCTAssertEqual(responses.count, 1)
        XCTAssertEqual(responses.first?.selectedSuggestion?.id, id)
        XCTAssertEqual(responses.first?.commandHeld, commandHeld ? true : nil)
      }
    }
  }

  func testCenteredEditorOwnsInputAndPreservesSessionDuringResize() throws {
    for dark in [false, true] {
      try withController(dark: dark) { controller, canvas, _, _ in
        var responses: [RadiusNativeOmniboxResponse] = []
        XCTAssertTrue(controller.showOmnibox(request: .init(promptId: "centered", targetTabId: 11,
          targetCellId: nil, sourceNativeLayoutRevision: 3, anchorRect: .init(x: 0, y: 0, width: 1, height: 1),
          initialValue: "", placeholder: "Search or Enter URL…"), inputHandler: { _ in }, resolveHandler: { responses.append($0) }))
        let suggestions = ["Example", "Documentation", "Bookmarks", "Extensions", "Help"].enumerated().map {
          RadiusNativeOmniboxSuggestion(id: "row-\($0.offset)", title: $0.element,
            url: "https://example.test/\($0.offset)")
        }
        XCTAssertTrue(controller.updateOmnibox(.init(suggestions: suggestions, selection: .init(line: 0, matchId: "row-0"), resultSeq: 1, sessionId: "owned-zero-prefix")))
        canvas.layoutSubtreeIfNeeded()
        let before = controller.omniboxDiagnosticsForTest()
        XCTAssertEqual(before.editorFrame.width, 720)
        XCTAssertEqual(before.editorFrame.x, 240)
        XCTAssertEqual(before.editorFrame.y, 224)
        // Five 38pt rows plus the explicit 24pt Pages heading and palette chrome.
        XCTAssertEqual(before.editorFrame.height, 324)
        try image(canvas, name: dark ? "centered-dark" : "centered-light")
        XCTAssertTrue(controller.replaceOmniboxTextForTest(promptId: "centered", value: "typed value"))
        canvas.frame.size.width = 1000
        canvas.subviews.first?.frame = canvas.bounds
        canvas.layoutSubtreeIfNeeded()
        let resized = controller.omniboxDiagnosticsForTest()
        XCTAssertTrue(resized.active)
        XCTAssertEqual(resized.value, "typed value")
        XCTAssertEqual(resized.editorFrame.x + resized.editorFrame.width / 2, 500)
        let address = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.address" })
        XCTAssertFalse(address.isHiddenOrHasHiddenAncestor, "The centered palette must not blank the sidebar address after relayout")
        XCTAssertFalse(controller.debugSiteControlIsHidden, "Page actions stay present behind centered search")
        XCTAssertTrue(controller.hideOmnibox(promptId: "centered"))
        XCTAssertEqual(responses.count, 1)
      }
    }
  }

  func testGeometryBoundsAcrossSidebarAndWindowSizes() throws {
    for width in [CGFloat(180), 220, 290, 360] {
      let address = RadiusNativeSidebarBrowserGeometry.address(sidebarWidth: width)
      let navigation = RadiusNativeSidebarBrowserGeometry.navigation(sidebarWidth: width)
      XCTAssertEqual(navigation.minX, address.minX)
      XCTAssertEqual(navigation.maxX, address.maxX)
      XCTAssertEqual(navigation.midY, 24)
      XCTAssertEqual(navigation.height, 32)
      XCTAssertEqual(address.minY - navigation.maxY, 6)
      let chrome = RadiusNativeSidebarBrowserGeometry.toolbar(sidebarWidth: width)
      let metrics = RadiusNativeTabMetrics.radiusDefaults
      XCTAssertEqual(address.minX, CGFloat(metrics.normalLeftInset))
      XCTAssertEqual(width - address.maxX, CGFloat(metrics.normalRightInset))
      XCTAssertTrue(address.contains(try XCTUnwrap(chrome.siteControlFrame)))
      for windowWidth in [CGFloat(640), 1200, 1900] {
        let bounds = CGRect(x: 0, y: 0, width: windowWidth, height: 760)
        let search = RadiusNativeSidebarBrowserGeometry.searchAnchor(in: bounds)
        XCTAssertTrue(bounds.contains(search)); XCTAssertEqual(search.midX, bounds.midX)
      }
    }
  }

  func testTopControlsOwnTheirFullSidebarTargets() throws {
    for dark in [false, true] {
      try withController(dark: dark) { controller, canvas, window, _ in
        let root = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.native-shell.root"
        })
        for id in ["toggle-sidebar", "navigate-back", "navigate-forward", "reload"] {
          let button = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.toolbar.\(id)"
          } as? NSButton)
          let frame = button.convert(button.bounds, to: canvas)
          XCTAssertEqual(frame.minY, 8, id)
          XCTAssertEqual(frame.height, 32, id)
          XCTAssertEqual(frame.width, 28, id)
          XCTAssertEqual((button as? RadiusNativeNavigationButton)?.visualFrame.size, CGSize(width: 28, height: 28))
          for x in [frame.minX + 1, frame.midX, frame.maxX - 1] {
            for y in [frame.minY + 1, frame.midY, frame.maxY - 1] {
              XCTAssertTrue(root.hitTest(CGPoint(x: x, y: y)) === button, id)
            }
          }
          let hover = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered,
            location: button.convert(CGPoint(x: 14, y: 14), to: nil), modifierFlags: [],
            timestamp: 1, windowNumber: window.windowNumber, context: nil,
            eventNumber: 1, trackingNumber: 1, userData: nil))
          button.mouseEntered(with: hover)
          XCTAssertEqual(button.convert(button.bounds, to: canvas), frame)
          button.mouseExited(with: hover)
          XCTAssertEqual(button.convert(button.bounds, to: canvas), frame)
        }
        XCTAssertEqual(controller.debugSidebarAddressFrame, CGRect(x: 8, y: 46, width: 280, height: 36))
        try image(canvas, name: dark ? "top-controls-dark" : "top-controls-light")
      }
    }
  }

  func testEmptyWindowKeepsSidebarToggleAndDisablesPageNavigation() throws {
    try withController { controller, canvas, _, _ in
      controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", sidebarWidth: 290, tabs: []), animated: false)
      canvas.layoutSubtreeIfNeeded()
      let toggle = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.toggle-sidebar" })
      XCTAssertFalse(toggle.isHiddenOrHasHiddenAncestor)
      for id in ["navigate-back", "navigate-forward", "reload"] {
        let button = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.toolbar.\(id)" } as? NSButton)
        XCTAssertFalse(button.isEnabled, id)
      }
    }
  }

  func testEmptyAddressBarUsesThePopulatedBarMaterial() throws {
    for dark in [false, true] {
      try withController(dark: dark) { controller, canvas, _, _ in
        @MainActor func visibleMaterial() throws -> RadiusNativeGlassEffectView {
          let materials = descendants(canvas).compactMap { $0 as? RadiusNativeGlassEffectView }.filter {
            $0.identifier?.rawValue == "radius.toolbar.url-glass" && !$0.isHiddenOrHasHiddenAncestor
          }
          XCTAssertEqual(materials.count, 1)
          return try XCTUnwrap(materials.first)
        }
        let populated = try visibleMaterial()
        let frame = populated.convert(populated.bounds, to: canvas)
        controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", dark: dark,
          sidebarWidth: 290, tabs: []), animated: false)
        canvas.layoutSubtreeIfNeeded()
        let empty = try visibleMaterial()
        XCTAssertEqual(empty.convert(empty.bounds, to: canvas), frame)
        XCTAssertEqual(empty.cornerRadius, populated.cornerRadius)
        XCTAssertEqual(empty.effectView.alphaValue, populated.effectView.alphaValue)
        XCTAssertEqual(empty.effectiveAppearance.name, populated.effectiveAppearance.name)
        XCTAssertEqual(empty.usesOpaqueFallback, populated.usesOpaqueFallback)
        let address = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.toolbar.address.sidebar" && !$0.isHiddenOrHasHiddenAncestor
        } as? RadiusNativeOmniboxActivationView)
        XCTAssertEqual(address.debugDisplayString, "Search or enter URL")
        address.setSurfaceHovered(true)
        XCTAssertEqual(address.layer?.backgroundColor?.alpha ?? 0, 0)
        XCTAssertNil(empty.hitTest(.zero))
      }
    }
  }

  func testEmptyWindowSettingsUsesTheSameCustomGlyphAndGeometryAsAnActiveTab() throws {
    for dark in [false, true] {
      var intents: [[String: Any]] = []
      try withController(dark: dark, onIntent: { intents.append($0) }) { controller, canvas, _, _ in
        controller.debugSetReducedMotion(true)
        let populatedState = controller.state
        for inset in [false, true] {
          if inset {
            XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
            XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          }
          canvas.layoutSubtreeIfNeeded()
          let active = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.toolbar.site-settings"
          } as? RadiusNativeURLBarActionButton)
          XCTAssertFalse(active.isHiddenOrHasHiddenAncestor)
          let activeFrame = active.convert(active.bounds, to: canvas)
          let activeGlyph = try XCTUnwrap(active.layer?.sublayers?.first as? CAShapeLayer)
          let expectedPath = try XCTUnwrap(activeGlyph.path)

          controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", dark: dark,
            sidebarWidth: 290, tabs: []), animated: false)
          canvas.layoutSubtreeIfNeeded()
          let empty = try XCTUnwrap(descendants(canvas).first {
            $0.accessibilityIdentifier() == "radius.sidebar.page-actions"
          } as? RadiusNativeURLBarActionButton)
          XCTAssertEqual(empty.kind, .site)
          XCTAssertNil(empty.image, "Do not substitute the SF Symbols sliders icon")
          XCTAssertFalse(empty.isHiddenOrHasHiddenAncestor)
          XCTAssertFalse(empty.isEnabled)
          XCTAssertEqual(empty.convert(empty.bounds, to: canvas), activeFrame)
          XCTAssertEqual(empty.accessibilityLabel(), "Site settings")
          let emptyGlyph = try XCTUnwrap(empty.layer?.sublayers?.first as? CAShapeLayer)
          XCTAssertEqual(emptyGlyph.path, expectedPath)
          XCTAssertEqual(emptyGlyph.fillColor, RadiusNativeURLBarTheme(dark: dark).disabled.chromeCGColor)
          XCTAssertNil(emptyGlyph.strokeColor)
          let count = intents.count
          empty.performClick(nil)
          XCTAssertEqual(intents.count, count, "An empty window must not dispatch page actions")
          try image(canvas, name: "empty-settings-\(dark ? "dark" : "light")-\(inset ? "inset" : "expanded")")

          controller.update(state: populatedState, animated: false)
          canvas.layoutSubtreeIfNeeded()
          XCTAssertTrue(empty.isHiddenOrHasHiddenAncestor)
          XCTAssertFalse(active.isHiddenOrHasHiddenAncestor)
          XCTAssertEqual(activeGlyph.path, expectedPath)
        }
      }
    }
  }

  func testRetiredFooterSearchKeepsItsNativeShortcutWithoutCreatingTabs() throws {
    var intents: [[String: Any]] = []
    try withController(onIntent: { intents.append($0) }) { controller, canvas, _, _ in
      let searches = descendants(canvas).filter { $0.accessibilityIdentifier() == "radius.native-shell.tab-search" }
      XCTAssertEqual(searches.count, 0, "Search Tabs lives in the omnibox, not a duplicated footer button")
      XCTAssertFalse(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.sidebar.new-tab" })
      let before = controller.debugSidebarAddressFrame
      XCTAssertTrue(controller.openTabSearchFromShortcut(allowCollapsedSidebarReveal: false))
      XCTAssertEqual(intents.count, 1)
      let json = try XCTUnwrap(intents.last)
      XCTAssertEqual(json["action"] as? String, "open-tab-search")
      let anchor = try XCTUnwrap(json["anchorRect"] as? [String: Any])
      XCTAssertEqual(anchor["x"] as? CGFloat, 0)
      XCTAssertEqual(anchor["y"] as? CGFloat, 0)
      XCTAssertEqual(controller.debugSidebarAddressFrame, before)
      XCTAssertEqual(controller.state.tabs.count, 2, "View dispatch does not invent a tab")
      XCTAssertTrue(descendants(canvas).contains { $0.accessibilityIdentifier() == "radius.native-shell.new-tab" },
        "Keep the New Tab action in the tab list")
    }
  }

  func testFooterSpaceCreationStaysRightAlignedAcrossSidebarWidthsAndEmptyWindows() throws {
    for dark in [false, true] {
      for width in [220.0, 290, 360] {
        try withController(dark: dark, sidebarWidth: width) { controller, canvas, _, _ in
          controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", dark: dark,
            sidebarWidth: width, tabs: []), animated: false)
          let footer = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.native-shell.add-space" } as? NSButton)
          XCTAssertTrue(footer.isHiddenOrHasHiddenAncestor, "No creation affordance without an eligible profile")
          controller.update(state: .init(revision: 3, shellId: "sidebar-browser-test",
            spaceCreation: .init(profileId: "test", profiles: [.init(id: "test", name: "Test")]),
            dark: dark, sidebarWidth: width, tabs: []), animated: false)
          let address = controller.debugSidebarAddressFrame
          XCTAssertEqual(address.maxX, width - 2)
          XCTAssertEqual(footer.frame.maxX, address.maxX)
          XCTAssertEqual(footer.frame.size, CGSize(width: 24, height: 24))
          XCTAssertEqual(footer.accessibilityLabel(), "Create a Space")
          XCTAssertTrue(footer.isEnabled)
          XCTAssertFalse(footer.isHiddenOrHasHiddenAncestor)
        }
      }
    }
  }

  func testCollapsedSidebarHidesRootCopyControlAndReopensAtTheSameAddressBounds() throws {
    try withController { controller, canvas, _, _ in
      controller.debugSetReducedMotion(true)
      let copy = try XCTUnwrap(descendants(canvas).first { $0.accessibilityIdentifier() == "radius.sidebar.copy-link" })
      let initial = controller.debugSidebarAddressFrame
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      canvas.layoutSubtreeIfNeeded()
      XCTAssertTrue(controller.debugSidebarCollapsed)
      XCTAssertTrue(copy.isHiddenOrHasHiddenAncestor)
      XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
      canvas.layoutSubtreeIfNeeded()
      XCTAssertFalse(controller.debugSidebarCollapsed)
      XCTAssertFalse(copy.isHiddenOrHasHiddenAncestor)
      XCTAssertEqual(controller.debugSidebarAddressFrame, initial)
    }
  }

  func testCopyLinkClickConfirmsInBothSidebarModesWithoutChangingFocusOrGeometry() throws {
    for dark in [false, true] {
      try withController(dark: dark) { controller, canvas, window, readGeometry in
        controller.debugSetReducedMotion(true)
        let copy = try XCTUnwrap(descendants(canvas).first {
          $0.accessibilityIdentifier() == "radius.sidebar.copy-link"
        } as? RadiusNativeCopyLinkButton)
        var copiedURLs: [String] = []
        copy.writeLink = { copiedURLs.append($0); return true }
        let input = NSTextField(frame: CGRect(x: 450, y: 150, width: 200, height: 24))
        canvas.addSubview(input)
        XCTAssertTrue(window.makeFirstResponder(input))
        let firstResponder = window.firstResponder
        for inset in [false, true] {
          if inset {
            XCTAssertTrue(controller.requestSidebarToggleFromShortcut())
            XCTAssertTrue(controller.revealCollapsedSidebarOverlay())
          }
          let frame = copy.frame
          let viewport = readGeometry()?.viewportRect
          copy.performClick(nil)
          XCTAssertTrue(copy.showsCopyConfirmation)
          XCTAssertEqual(copiedURLs.last, "https://example.test/")
          XCTAssertEqual(copy.frame, frame)
          XCTAssertEqual(readGeometry()?.viewportRect, viewport)
          XCTAssertTrue(window.firstResponder === firstResponder)
          controller.update(state: controller.state, animated: false)
          XCTAssertTrue(copy.showsCopyConfirmation, "Native relayout must not erase feedback")
          try image(canvas, name: "copy-confirmation-\(dark ? "dark" : "light")-\(inset ? "inset" : "regular")")
          copy.resetCopyFeedback()
        }
        XCTAssertEqual(copiedURLs.count, 2)
        copy.performClick(nil)
        controller.update(state: .init(revision: 2, shellId: "sidebar-browser-test", dark: dark,
          activeTabId: 12, tabs: controller.state.tabs), animated: false)
        XCTAssertFalse(copy.showsCopyConfirmation)
        copy.performClick(nil)
        XCTAssertEqual(copiedURLs.last, "https://docs.example.test/")
        XCTAssertTrue(copy.showsCopyConfirmation)
        controller.detach()
        XCTAssertFalse(copy.showsCopyConfirmation)
      }
    }
  }

  func testPageActionsAreBoundedEnabledAndResolveOnlyOnce() throws {
    for dark in [false, true] {
      let session = RadiusNativeSidebarPageActions()
      var chosen: [RadiusNativeSidebarPageAction] = []
      let presentation = RadiusNativeSinglePaneLayout(enabled: true, targetWebContentsId: 11,
        extensionToolbarVisible: true, extensionActions: [
          .init(extensionId: "first", title: "Test Extension", enabled: true),
          .init(extensionId: "disabled", title: String(repeating: "Long extension name ", count: 30), enabled: false)
        ], terminalActionVisible: true, diffActionVisible: true, pwaInstallActionVisible: true,
         bookmarkActionVisible: true, siteMenuVisible: true)
      let content = session.makeContent(presentation: presentation, dark: dark, onAction: { chosen.append($0) })
      let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 300, height: 650), styleMask: [.borderless], backing: .buffered, defer: true)
      window.isReleasedWhenClosed = false
      defer { window.close() }
      let canvas = Canvas(frame: .init(x: 0, y: 0, width: 300, height: 650)); canvas.dark = dark
      window.contentView = canvas
      content.view.frame.origin = CGPoint(x: 20, y: 20); canvas.addSubview(content.view)
      canvas.layoutSubtreeIfNeeded()
      let buttons = descendants(content.view).compactMap { $0 as? NSButton }
      XCTAssertEqual(buttons.count, 8)
      XCTAssertTrue(buttons.allSatisfy { content.view.bounds.contains($0.convert($0.bounds, to: content.view)) })
      let extensionButton = try XCTUnwrap(buttons.first { $0.title == "Test Extension" })
      XCTAssertFalse(try XCTUnwrap(buttons.first { $0.title.hasPrefix("Long extension") }).isEnabled)
      try image(canvas, name: dark ? "page-actions-dark" : "page-actions-light")
      extensionButton.performClick(nil); extensionButton.performClick(nil)
      XCTAssertEqual(chosen, [.extensionAction("first")])
      XCTAssertFalse(window.isVisible)
    }
  }

  func testCompactSplitRetainsPerPaneAddressAndCloseWithoutProductActionOverflow() throws {
    let chrome = RadiusNativeSidebarBrowserGeometry.splitToolbar(address: .init(x: 300, y: 12, width: 310, height: 31), close: true)
    XCTAssertEqual(chrome.closeSplitControlFrame?.maxX, 610)
    XCTAssertEqual(chrome.omniboxSurfaceFrame?.minX, 364)
    XCTAssertNotNil(chrome.siteControlFrame); XCTAssertNotNil(chrome.splitControlFrame)
    XCTAssertNil(chrome.extensionToolbarFrame);
    XCTAssertTrue(try XCTUnwrap(chrome.omniboxSurfaceFrame).contains(try XCTUnwrap(chrome.siteControlFrame)))
  }

  func testPageActionsScrollWithoutDroppingExtensions() throws {
    let session = RadiusNativeSidebarPageActions()
    let content = session.makeContent(presentation: .init(enabled: true, targetWebContentsId: 11,
      extensionToolbarVisible: true, extensionActions: (0..<30).map {
        .init(extensionId: "extension-\($0)", title: "Extension \($0)")
      }), dark: false, maxHeight: 300, onAction: { _ in })
    content.view.layoutSubtreeIfNeeded()
    XCTAssertLessThanOrEqual(content.view.frame.height, 300)
    let scroll = try XCTUnwrap(content.view.subviews.first as? NSScrollView)
    XCTAssertGreaterThan(try XCTUnwrap(scroll.documentView).frame.height, scroll.bounds.height)
    XCTAssertEqual(descendants(content.view).compactMap { $0 as? NSButton }.filter { $0.title.hasPrefix("Extension ") }.count, 30)
  }

  func testCompactSplitHasOnlyOneToolbarEvenWhenBookmarksPreferenceIsVisible() throws {
    let panes: [RadiusNativeSplitPaneGeometry] = [
      .init(cellId: "cell-0", tabId: 11, frame: CGRect(x: 0, y: 0, width: 400, height: 700), focused: true),
      .init(cellId: "cell-1", tabId: 12, frame: CGRect(x: 400, y: 0, width: 400, height: 700), focused: false)
    ]
    let presentations = panes.map { pane in RadiusNativeSplitPaneToolbar(
      presentationRevision: 1, cellId: pane.cellId, tabId: pane.tabId, bookmarksVisible: true,
      addressBarPresentation: .init(tabId: pane.tabId, url: "about:blank")) }
    let contexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(presentations: presentations,
      panes: panes, contentFullscreen: false, sidebarNavigation: true)
    XCTAssertEqual(contexts.count, 2)
    XCTAssertTrue(contexts.allSatisfy { !$0.showsBookmarksBar && $0.presentation.bookmarksVisible })
    let viewports = RadiusNativeSplitViewportGeometryEngine.layout(panes: panes, toolbarContexts: contexts, contentFullscreen: false)
    XCTAssertEqual(viewports.count, 2)
    XCTAssertTrue(viewports.allSatisfy { $0.viewportRect.y == 39 })
  }

  private func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
  private func image(_ canvas: NSView, name: String) throws {
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_SIDEBAR_BROWSER_IMAGES"] else { return }
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(canvas.bounds.width * 2),
      pixelsHigh: Int(canvas.bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
      isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = canvas.bounds.size
    canvas.cacheDisplay(in: canvas.bounds, to: bitmap)
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: URL(fileURLWithPath: directory).appendingPathComponent(name + ".png"))
  }
}

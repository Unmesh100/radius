import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeSpaceHostTests: XCTestCase {
  private func paneState(_ base: RadiusNativeBrowserShellState, count: Int,
                         revision: Int, fullscreen: Bool = false) -> RadiusNativeBrowserShellState {
    let tabs = (1...count).map { RadiusNativeTab(tabId: $0, title: "Pane \($0)",
      url: "https://example.test/\($0)", active: $0 == 1) }
    let children = tabs.map { RadiusNativeTabSlotNode.leaf(id: "cell-\($0.tabId)", tabId: $0.tabId) }
    let root = count == 1 ? children[0]
      : RadiusNativeTabSlotNode.split(id: "split", axis: .horizontal, children: children, sizes: nil)
    let slot = RadiusNativeTabSlot(id: "slot-\(base.shellId)", root: root)
    return .init(revision: revision, nativeRevision: revision, nativeLayoutRevision: revision,
      shellId: base.shellId, spaces: base.spaces, activeTabId: 1, sidebarWidth: 260,
      contentFullscreen: fullscreen,
      singlePaneLayout: .init(enabled: count == 1, targetWebContentsId: count == 1 ? 1 : nil),
      splitPaneToolbars: count == 1 ? [] : tabs.map {
        .init(cellId: "cell-\($0.tabId)", tabId: $0.tabId,
          addressBarPresentation: .init(tabId: $0.tabId, url: $0.url))
      }, tabs: tabs, tabGroups: [.init(id: "group", name: "Owned group", tabIds: tabs.map(\.tabId))],
      splitLayout: .init(slots: [slot], activeSlotId: slot.id, focusedCellId: "cell-1"))
  }

  func testWarmSpacePublishesPreparedPaneInputWithoutAnotherLayout() throws {
    for count in [1, 2, 4, 8] {
      let f = try Fixture(); defer { f.close() }
      for index in f.shells.indices {
        f.states[index] = paneState(f.states[index], count: count, revision: 10 + index)
        f.shells[index].update(state: f.states[index], animated: false)
        XCTAssertEqual(f.shells[index].paneInputConfigurationRevision, index == 0 ? 10 : nil)
        if index != 0 { XCTAssertNil(f.shells[index].debugSidebarPaneInputSlotId) }
      }
      let frames = f.roots.map(\.frame)
      var previous = 0
      for selected in [1, 2, 0, 2, 1, 0] {
        let target = f.shells[selected], reuse = target.spaceLayoutReuseCount
        XCTAssertTrue(target.presentSpace(from: f.shells[previous], direction: 1))
        XCTAssertEqual(target.paneInputConfigurationRevision, UInt64(10 + selected))
        XCTAssertEqual(target.debugSidebarPaneInputSlotId, "slot-\(target.state.shellId)")
        XCTAssertNil(f.shells[previous].paneInputConfigurationRevision)
        XCTAssertNil(f.shells[previous].debugSidebarPaneInputSlotId)
        XCTAssertEqual(target.spaceLayoutReuseCount, reuse + 1, "Input rebinding must keep the warm-layout fast path")
        XCTAssertEqual(f.roots.map(\.frame), frames)
        XCTAssertEqual(target.state, f.states[selected], "Presentation must not mutate the native model or focus")
        previous = selected
      }
    }
  }

  func testHiddenModelUpdatesPrimeLatestInputButFullscreenStaysIneligible() throws {
    let f = try Fixture(); defer { f.close() }
    let target = f.shells[1]
    target.update(state: paneState(f.states[1], count: 2, revision: 20), animated: false)
    target.update(state: paneState(f.states[1], count: 8, revision: 21), animated: false)
    XCTAssertNil(target.paneInputConfigurationRevision)
    XCTAssertTrue(target.presentSpace(from: f.shells[0], direction: 1))
    XCTAssertEqual(target.paneInputConfigurationRevision, 21)
    XCTAssertEqual(target.spaceLayoutReuseCount, 1)
    XCTAssertTrue(f.shells[0].presentSpace(from: target, direction: -1))
    target.update(state: paneState(f.states[1], count: 4, revision: 22, fullscreen: true), animated: false)
    XCTAssertTrue(target.presentSpace(from: f.shells[0], direction: 1))
    XCTAssertNil(target.paneInputConfigurationRevision)
    XCTAssertNil(target.debugSidebarPaneInputSlotId)
    target.update(state: paneState(f.states[1], count: 4, revision: 23), animated: false)
    XCTAssertEqual(target.paneInputConfigurationRevision, 23)
  }

  func testExplicitPresentationRestoresInputFromTheLatestHiddenModel() throws {
    let f = try Fixture(); defer { f.close() }
    let target = f.shells[0]
    target.update(state: paneState(f.states[0], count: 2, revision: 30), animated: false)
    XCTAssertEqual(target.paneInputConfigurationRevision, 30)
    XCTAssertTrue(target.setSpacePresented(false))
    XCTAssertNil(target.paneInputConfigurationRevision)
    target.update(state: paneState(f.states[0], count: 4, revision: 31), animated: false)
    XCTAssertNil(target.paneInputConfigurationRevision)
    XCTAssertTrue(target.setSpacePresented(true))
    XCTAssertEqual(target.paneInputConfigurationRevision, 31)
    XCTAssertEqual(target.debugSidebarPaneInputSlotId, "slot-\(target.state.shellId)")
  }

  func testRepeatedRehostNeverLeavesDuplicateSidebarRowsOrChrome() throws {
    let f = try Fixture(sharedPinned: true, sharedPinnedCount: 4, grouped: true)
    defer { f.close() }
    let destination = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    destination.isReleasedWhenClosed = false
    defer { destination.close() }
    let environment = ProcessInfo.processInfo.environment
    if let displayID = environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) {
      let screen = try XCTUnwrap(NSScreen.screens.first {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
      })
      destination.setFrameOrigin(.init(x: screen.frame.minX + 20, y: screen.frame.minY + 20))
      XCTAssertTrue(screen.frame.contains(destination.frame))
    }
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    func rowCounts(_ window: NSWindow) -> [String: Int] {
      Dictionary(grouping: descendants(window.contentView!).compactMap { $0 as? RadiusNativeTabRowView },
        by: { $0.item.id }).mapValues(\.count)
    }
    func chromeCounts(_ window: NSWindow) -> [String: Int] {
      Dictionary(grouping: descendants(window.contentView!).filter {
        String(describing: type(of: $0)) == "RadiusNativeSidebarChromeRowView" || $0 is RadiusNativeGroupSurfaceView
      }, by: { $0.identifier?.rawValue ?? String(describing: type(of: $0)) }).mapValues(\.count)
    }
    let original = rowCounts(f.window)
    let originalChrome = chromeCounts(f.window)
    let originalViews = Set(descendants(f.window.contentView!).filter {
      $0 is RadiusNativeTabRowView || $0 is RadiusNativeGroupSurfaceView
        || String(describing: type(of: $0)) == "RadiusNativeSidebarChromeRowView"
    }.map(ObjectIdentifier.init))
    XCTAssertFalse(original.isEmpty)
    XCTAssertTrue(original.values.allSatisfy { $0 == 1 })
    for iteration in 0..<3 {
      XCTAssertTrue(f.shells[0].rehost(to: try XCTUnwrap(destination.contentView)))
      XCTAssertTrue(f.shells[0].setSpacePresented(true))
      let moved = rowCounts(destination)
      XCTAssertEqual(moved.count, original.count / 3, "Exactly one Space's original rows, never stale copies")
      XCTAssertTrue(moved.values.allSatisfy { $0 == 1 }, "Rehost must remove old rows from their retained containers")
      let movedViews = descendants(destination.contentView!).filter {
        $0 is RadiusNativeTabRowView || $0 is RadiusNativeGroupSurfaceView
          || String(describing: type(of: $0)) == "RadiusNativeSidebarChromeRowView"
      }
      XCTAssertTrue(movedViews.allSatisfy { originalViews.contains(ObjectIdentifier($0)) },
        "Rehosting reuses native rows, group backgrounds and section chrome")
      if iteration == 2, environment["CODEX_VIRTUAL_DISPLAY_ID"] != nil,
        let screenshot = environment["RADIUS_REHOST_SCREENSHOT"] {
        destination.orderFront(nil)
        destination.contentView?.layoutSubtreeIfNeeded()
        destination.displayIfNeeded()
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-x", "-o", "-l", String(destination.windowNumber), screenshot]
        try capture.run(); capture.waitUntilExit()
        XCTAssertEqual(capture.terminationStatus, 0)
        destination.orderOut(nil)
      }
      XCTAssertTrue(f.shells[0].rehost(to: try XCTUnwrap(f.window.contentView)))
      XCTAssertTrue(f.shells[0].setSpacePresented(true))
      XCTAssertEqual(rowCounts(f.window), original)
      XCTAssertEqual(chromeCounts(f.window), originalChrome, "Section chrome cannot accumulate either")
      XCTAssertTrue(rowCounts(destination).isEmpty)
    }
  }

  func testArtworkPreparationFollowsOnlyTheSelectedSpaceAndItsNeighbours() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 260, height: 400),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let home = try XCTUnwrap(window.contentView)
    let host = RadiusNativeSpacePageHost()
    let pages = (0..<5).map { _ in RadiusNativeSpacePageView(frame: home.bounds) }
    let backdrops = (0..<5).map { _ in RadiusNativeWindowBackdropView(frame: home.bounds) }
    let spaces = (0..<5).map { RadiusNativeSpace(id: "s\($0)", name: "Space \($0)", color: "#7788aa", active: $0 == 2) }
    defer { pages.forEach { host.unregister($0) }; window.close() }
    for index in pages.indices {
      let backdrop = backdrops[index]
      backdrop.updateTheme(.init(accentColor: .rgb255(Double(index) * 40, 100, 200)), dark: false)
      home.addSubview(backdrop); backdrop.update(path: CGPath(rect: home.bounds, transform: nil))
      home.addSubview(pages[index])
      host.register(pages[index], in: home, presented: index == 2, backdrop: backdrop)
      host.update(pages[index], eligible: true, spaceId: spaces[index].id, spaces: spaces)
    }
    XCTAssertEqual(backdrops[2].spacePresentationView.preparedAppearances,
      [2, 1, 3].map { backdrops[$0].spaceAppearance })
    XCTAssertTrue([0, 1, 3, 4].allSatisfy { backdrops[$0].spacePresentationView.preparedAppearances.isEmpty })
    backdrops[1].updateTheme(.init(accentColor: .rgb255(255, 10, 20)), dark: true)
    XCTAssertEqual(backdrops[2].spacePresentationView.preparedAppearances[1], backdrops[1].spaceAppearance)
    XCTAssertTrue(host.select(pages[4], direction: 1, animated: false))
    XCTAssertEqual(backdrops[4].spacePresentationView.preparedAppearances,
      [4, 3].map { backdrops[$0].spaceAppearance })
    XCTAssertTrue(backdrops[2].spacePresentationView.preparedAppearances.isEmpty)
    host.unregister(pages[3])
    XCTAssertEqual(backdrops[4].spacePresentationView.preparedAppearances, [backdrops[4].spaceAppearance])
  }

  @MainActor private final class Fixture {
    let window: NSWindow
    var shells: [RadiusNativeBrowserShellController] = []
    var roots: [NSView] = []
    var states: [RadiusNativeBrowserShellState] = []
    var intents: [[String: Any]] = []
    let suite = "NativeSpaceHost.\(UUID().uuidString)"
    let defaults: UserDefaults

    init(sharedPinned: Bool = false, pinnedActive: Bool = false, sharedPinnedCount: Int = 1, grouped: Bool = false) throws {
      _ = NSApplication.shared
      defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
      window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 700),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let container = try XCTUnwrap(window.contentView)
      for index in 0..<3 {
        let state = RadiusNativeBrowserShellState(revision: 1, nativeRevision: 1,
          nativeLayoutRevision: 1, shellId: "space-\(index)",
          spaces: (0..<3).map { .init(id: "p\($0)", name: "Profile \($0)", color: "#7788aa", active: $0 == index) },
          activeTabId: pinnedActive ? 100 + index : index + 1, sidebarWidth: 260,
          tabs: [.init(tabId: index + 1, title: "Space \(index) tab", url: "about:blank", active: !pinnedActive)]
            + (sharedPinned ? (0..<sharedPinnedCount).map { pin in
              .init(tabId: 100 * (pin + 1) + index, title: "Shared pin \(pin)", url: "https://example.test/\(pin)",
                active: pinnedActive && pin == 0, pinned: true)
            } : []),
          tabGroups: grouped ? [.init(id: "group-\(index)", name: "Getting Started", tabIds: [index + 1])] : [])
        states.append(state)
        let controller = RadiusNativeBrowserShellController(sourceView: container, state: state,
          intentDelivery: .legacyJSON { [weak self] in self?.intents.append($0) },
          sidebarPreferenceStore: .init(defaults: defaults))
        controller.debugSetReducedMotion(true)
        XCTAssertTrue(controller.attach())
        shells.append(controller)
        roots.append(try XCTUnwrap(container.subviews.last {
          $0.accessibilityIdentifier() == "radius.native-shell.root"
        }))
        XCTAssertTrue(controller.setSpacePresented(index == 0))
      }
      intents = []
    }

    func close() {
      shells.reversed().forEach { $0.detach() }
      XCTAssertFalse(window.isVisible)
      window.close()
      defaults.removePersistentDomain(forName: suite)
    }
  }

  func testReturningToRetainedPageRestoresVisibleRowTrackingAreas() throws {
    let f = try Fixture(); defer { f.close() }
    let host = RadiusNativeSpacePageHost.forWindow(f.window)
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let rows = try (0..<3).map { index in
      try XCTUnwrap(descendants(host.surface).compactMap { $0 as? RadiusNativeTabRowView }
        .first { $0.item.tabIds == [index + 1] })
    }
    var previous = 0
    for index in [1, 2, 0, 2, 1, 0] {
      // Reproduce AppKit refreshing a parked page before it is presented.
      rows[index].updateTrackingAreas()
      XCTAssertTrue(f.shells[index].presentSpace(from: f.shells[previous], direction: index > previous ? 1 : -1))
      let row = rows[index]
      let center = CGPoint(x: row.bounds.midX, y: row.bounds.midY)
      XCTAssertTrue(row.visiblePointerHitRect.contains(center))
      XCTAssertTrue(row.trackingAreas.contains { $0.owner as? NSView === row
        && $0.options.contains(.mouseEnteredAndExited) && $0.rect.contains(center) },
        "Space \(index)'s visible row must receive hover without another layout or pointer move")
      previous = index
    }
  }

  func testIdenticalPinsTravelWhileProjectsAndTabsChromeStayFixedAcrossSwipeAndReversal() throws {
    for active in [false, true] {
      let f = try Fixture(sharedPinned: true, pinnedActive: active, sharedPinnedCount: 2); defer { f.close() }
      let host = RadiusNativeSpacePageHost.forWindow(f.window)
      func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
      let pages = try (0..<3).map { index in
        try XCTUnwrap(descendants(host.surface).compactMap { $0 as? RadiusNativeSpacePageView }.first { page in
          descendants(page).compactMap { $0 as? RadiusNativeTabRowView }.contains { $0.item.tabIds == [100 + index] }
        })
      }
      let pins = try pages.map { page in
        try XCTUnwrap(descendants(page).compactMap { $0 as? RadiusNativeTabRowView }.first { $0.item.pinned })
      }
      let parents = pins.map(\.superview)
      let originalFrames = pins.map(\.frame)
      func assertStationary(_ indices: [Int]) throws {
        for index in indices {
          let page = pages[index]
          let elements = try XCTUnwrap(page.stationaryElements?())
          XCTAssertEqual(elements.count, 5, "Projects, divider, Tabs header, and New Tab")
          XCTAssertFalse(elements.contains { $0.content.first?.first == "pinned-layout" })
          for kind in ["projectsBoundary", "tabsHeader", "newTab"] {
            XCTAssertEqual(elements.filter { $0.content.first?.first == kind }.count, 1)
          }
          let pageTranslation = try XCTUnwrap(page.superview?.layer).sublayerTransform.m41
            + (host.surface.track.layer?.sublayerTransform.m41 ?? 0)
          for element in elements {
            for view in element.views {
              XCTAssertEqual((view.layer?.transform.m41 ?? 0) + pageTranslation, 0, accuracy: 0.001,
                "Space \(index), \(element.content), view \(view.identifier?.rawValue ?? String(describing: type(of: view)))")
            }
          }
          if active {
            let selection = try XCTUnwrap(descendants(page).first {
              $0.identifier?.rawValue == "radius.tab.selection-glide.pinned"
            })
            XCTAssertTrue(CATransform3DIsIdentity(try XCTUnwrap(selection.layer).transform),
              "The active pinned highlight must travel with its favicon")
          }
          XCTAssertEqual(pins[index].frame, originalFrames[index])
          XCTAssertTrue(pins[index].superview === parents[index])
          XCTAssertFalse(page.acceptsSpaceInput)
          for row in descendants(page).compactMap({ $0 as? RadiusNativeTabRowView }) {
            XCTAssertTrue(CATransform3DIsIdentity(try XCTUnwrap(row.layer).transform),
              "Pinned and ordinary tabs must travel with their Space, including identical pins")
          }
        }
      }
      let spaces = f.states[0].spaces
      for translation: CGFloat in [-1, -65, -130, -259, -40] {
        host.trackSwipe(from: pages[0], spaces: spaces, translation: translation)
        try assertStationary([0, 1])
      }
      host.cancelSwipe(from: pages[0], animated: false)
      XCTAssertTrue(pins.allSatisfy { CATransform3DIsIdentity($0.layer!.transform) })
      XCTAssertTrue(pages[0].acceptsSpaceInput)
      f.shells.forEach { $0.debugSetReducedMotion(false) }
      host.trackSwipe(from: pages[0], spaces: spaces, translation: -100)
      XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
      try assertStationary([0, 1])
      host.trackSwipe(from: pages[1], spaces: f.states[1].spaces, translation: 20)
      try assertStationary([0, 1])
      host.settle()
      XCTAssertTrue(pins.allSatisfy { CATransform3DIsIdentity($0.layer!.transform) })
      for page in pages {
        for element in page.stationaryElements?() ?? [] {
          XCTAssertTrue(element.views.allSatisfy { CATransform3DIsIdentity($0.layer!.transform) })
        }
      }
      XCTAssertTrue(pages[1].acceptsSpaceInput)
    }
  }

  func testCaptureSpaceSwipeDirections() throws {
    guard let output = ProcessInfo.processInfo.environment["RADIUS_SPACE_CLIP_CAPTURE"],
      let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init),
      let screen = NSScreen.screens.first(where: {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
      }) else { throw XCTSkip("Requires isolated capture") }
    for active in [false, true] {
      for translation: CGFloat in [-100, 100] {
        let f = try Fixture(sharedPinned: true, pinnedActive: active, sharedPinnedCount: 2)
        defer { f.close() }
        let host = RadiusNativeSpacePageHost.forWindow(f.window)
        XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
        host.settle()
        f.window.setFrameOrigin(.init(x: screen.frame.minX + 40, y: screen.frame.minY + 40))
        XCTAssertTrue(screen.frame.contains(f.window.frame))
        f.window.orderFront(nil)
        defer { f.window.orderOut(nil) }
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
        let page = try XCTUnwrap(descendants(host.surface).compactMap { $0 as? RadiusNativeSpacePageView }
          .first { $0.acceptsSpaceInput })
        host.trackSwipe(from: page, spaces: f.states[1].spaces, translation: translation)
        RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        let capture = Process()
        capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        capture.arguments = ["-x", "-o", "-l", String(f.window.windowNumber), output + (active ? "-active" : "") + "-\(Int(translation)).png"]
        try capture.run(); capture.waitUntilExit()
        XCTAssertEqual(capture.terminationStatus, 0)
        host.cancelSwipe(from: page, animated: false)
      }
    }
  }

  func testSwipePagesCoverTheDockedGutterWithoutChangingRowOrFooterWidths() throws {
    let f = try Fixture(sharedPinned: true, sharedPinnedCount: 2)
    defer { f.close() }
    let host = RadiusNativeSpacePageHost.forWindow(f.window)
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let pages = descendants(host.surface).compactMap { $0 as? RadiusNativeSpacePageView }
      .filter { $0.stationaryElements != nil }
    let width = CGFloat(f.states[0].sidebarWidth)
    let edge = width + RadiusNativeBrowserGeometryEngine.outerInset
    let rows = pages.flatMap { descendants($0).compactMap { $0 as? RadiusNativeTabRowView } }
    XCTAssertFalse(rows.isEmpty)
    let frames = rows.map(\.frame)
    let footers = descendants(try XCTUnwrap(f.window.contentView)).compactMap { $0 as? RadiusNativeSpacesView }
    XCTAssertFalse(footers.isEmpty)
    let footerFrames = footers.map(\.frame)
    XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
    host.settle()
    let source = try XCTUnwrap(pages.first { $0.acceptsSpaceInput })
    for translation: CGFloat in [-200, -100, -40, 40, 100, 200] {
      host.trackSwipe(from: source, spaces: f.states[1].spaces, translation: translation)
      XCTAssertEqual(host.surface.frame.maxX, edge,
        "Moving rows must paint up to the browser card, not stop inside its leading gutter")
      for page in pages where !page.isHidden {
        XCTAssertEqual(page.bounds.width, edge)
        let document = try XCTUnwrap(descendants(page).compactMap { $0 as? RadiusNativeShellDocumentView }.first)
        let clip = try XCTUnwrap(document.superview as? NSClipView)
        let scroll = try XCTUnwrap(clip.superview as? NSScrollView)
        for view in [document, clip, scroll] as [NSView] {
          XCTAssertEqual(view.bounds.width, edge, "Every regular-tab clip must reach the same right edge")
        }
      }
      XCTAssertEqual(rows.map(\.frame), frames, "Extending transparent clips cannot widen the rows")
      XCTAssertEqual(footers.map(\.frame), footerFrames, "The dot strip keeps its logical centerline")
      host.cancelSwipe(from: source, animated: false)
    }
  }

  func testFloatingSidebarStationaryRowsHaveNoClippingGapAtThePageSeam() throws {
    let f = try Fixture(); defer { f.close() }
    XCTAssertTrue(f.shells[0].requestSidebarToggleFromShortcut())
    XCTAssertTrue(f.shells[0].revealCollapsedSidebarOverlay())
    XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
    XCTAssertTrue(f.shells[0].presentSpace(from: f.shells[1], direction: -1))
    let host = RadiusNativeSpacePageHost.forWindow(f.window)
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let pages = descendants(host.surface).compactMap { $0 as? RadiusNativeSpacePageView }
      .filter { $0.stationaryElements != nil }
    let source = try XCTUnwrap(pages.first { $0.acceptsSpaceInput })
    XCTAssertGreaterThan(host.surface.bounds.width, 260, "Exercise the floating glass gutter")
    host.trackSwipe(from: source, spaces: f.states[0].spaces, translation: -130.25)
    for page in pages where !page.isHidden {
      let document = try XCTUnwrap(descendants(page).compactMap { $0 as? RadiusNativeShellDocumentView }.first)
      let clip = try XCTUnwrap(document.superview as? NSClipView)
      let scroll = try XCTUnwrap(clip.superview as? NSScrollView)
      for view in [document, clip, scroll] as [NSView] {
        XCTAssertEqual(view.bounds.width, host.surface.bounds.width, accuracy: 0.001,
          "Nested clips must meet at the same seam as the moving pages")
      }
      let divider = try XCTUnwrap(page.stationaryElements?().first { $0.content.first?.first == "projectsBoundary" })
      XCTAssertLessThan(divider.frame.maxX, 260, "Widening transparent clips must not widen visible rows")
    }
    if let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) {
      let screen = try XCTUnwrap(NSScreen.screens.first {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
      })
      let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
      f.window.setFrameOrigin(.init(x: screen.frame.minX + 40, y: screen.frame.minY + 40))
      XCTAssertTrue(screen.frame.contains(f.window.frame))
      f.window.orderFront(nil)
      f.window.contentView?.displayIfNeeded()
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
      host.surface.layoutSubtreeIfNeeded()
      let placeholders = try pages.filter { !$0.isHidden }.map { page in
        try XCTUnwrap(page.stationaryElements?().first { $0.content.first?.first == "projects-empty" })
      }
      XCTAssertEqual(placeholders.count, 2)
      // Solid test ink makes a missing seam column measurable.
      for item in placeholders {
        let view = try XCTUnwrap(item.views.first)
        view.subviews.forEach { $0.isHidden = true }
        view.layer?.cornerRadius = 0
        view.layer?.backgroundColor = NSColor.red.cgColor
      }
      for translation: CGFloat in [-60, -130.25, -200.5, -100.75] {
        host.trackSwipe(from: source, spaces: f.states[0].spaces, translation: translation)
        let scale = f.window.backingScaleFactor
        let width = Int(host.surface.bounds.width * scale), height = Int(host.surface.bounds.height * scale)
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height,
          bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue))
        context.scaleBy(x: scale, y: scale)
        try XCTUnwrap(host.surface.layer).render(in: context)
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        let fullestRow = (0..<height).map { y in
          (0..<width).filter { x in
            bytes[(y * width + x) * 4] > 240 && bytes[(y * width + x) * 4 + 1] < 10
          }.count
        }.max()
        XCTAssertEqual(fullestRow, Int(placeholders[0].frame.width * scale),
          "No missing strip when the seam crosses the stationary placeholder at \(translation)")
      }
      f.window.orderOut(nil)
      XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
    }
    host.cancelSwipe(from: source, animated: false)
  }

  func testStationaryMatchingRequiresSameContentAndPositionAndRestoresOnRemoval() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 260, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let home = try XCTUnwrap(window.contentView)
    let host = RadiusNativeSpacePageHost()
    let pages = (0..<2).map { _ in RadiusNativeSpacePageView(frame: home.bounds) }
    let tiles = pages.map { page in
      let tile = NSView(frame: .init(x: 40, y: 110, width: 60, height: 40))
      tile.wantsLayer = true; tile.layer?.backgroundColor = NSColor.red.cgColor
      page.addSubview(tile)
      return tile
    }
    var content = ["same", "same"]
    let spaces = (0..<2).map { RadiusNativeSpace(id: "s\($0)", name: "Space", color: "#7788aa", active: $0 == 0) }
    defer { pages.forEach { host.unregister($0) }; window.close() }
    for index in pages.indices {
      home.addSubview(pages[index])
      pages[index].stationaryElements = {
        [.init(content: [[content[index]]], frame: tiles[index].frame, views: [tiles[index]])]
      }
      host.register(pages[index], in: home, presented: index == 0)
      host.update(pages[index], eligible: true, spaceId: "s\(index)")
    }
    func swipe() { host.trackSwipe(from: pages[0], spaces: spaces, translation: -130) }
    swipe()
    if let displayID = ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"].flatMap(UInt32.init) {
      let screen = try XCTUnwrap(NSScreen.screens.first {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
      })
      let foreground = NSWorkspace.shared.frontmostApplication?.processIdentifier
      window.setFrameOrigin(.init(x: screen.frame.minX + 40, y: screen.frame.minY + 40))
      XCTAssertTrue(screen.frame.contains(window.frame))
      window.orderFront(nil)
      home.displayIfNeeded()
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
      // Render the real compositor tree while the page seam crosses the tile.
      // Two counter-translated copies must paint exactly one complete rectangle.
      host.surface.layoutSubtreeIfNeeded()
      for translation: CGFloat in [-20, -160, -190, -200, -210, -240] {
        host.trackSwipe(from: pages[0], spaces: spaces, translation: translation)
        let width = Int(host.surface.bounds.width), height = Int(host.surface.bounds.height)
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height,
          bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue))
        try XCTUnwrap(host.surface.layer).render(in: context)
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        var paintedX: [Int] = []
        for y in 0..<height {
          for x in 0..<width where bytes[(y * width + x) * 4] > 240
            && bytes[(y * width + x) * 4 + 1] < 10 {
            paintedX.append(x)
          }
        }
        XCTAssertEqual(paintedX.min(), 40, "translation \(translation)")
        XCTAssertEqual(paintedX.max(), 99, "translation \(translation)")
        XCTAssertEqual(paintedX.count, 60 * 40, "No clipping gap or duplicate tile at the seam")
      }
      window.orderOut(nil)
      XCTAssertEqual(NSWorkspace.shared.frontmostApplication?.processIdentifier, foreground)
    }
    content[1] = "different"
    swipe()
    XCTAssertTrue(tiles.allSatisfy { CATransform3DIsIdentity($0.layer!.transform) })
    content[1] = "same"
    tiles[1].frame.origin.y += 1
    swipe()
    XCTAssertTrue(tiles.allSatisfy { CATransform3DIsIdentity($0.layer!.transform) })
    tiles[1].frame.origin.y -= 1
    swipe()
    XCTAssertFalse(CATransform3DIsIdentity(tiles[0].layer!.transform))
    host.unregister(pages[1])
    XCTAssertTrue(tiles.allSatisfy { CATransform3DIsIdentity($0.layer!.transform) })
    XCTAssertTrue(tiles[1].superview === pages[1])
    host.cancelSwipe(from: pages[0], animated: false)
    XCTAssertFalse(window.isVisible)
  }

  func testRetainedShellsShareOneWindowAndOnlySelectionIsInteractive() throws {
    let f = try Fixture(); defer { f.close() }
    let content = f.window.contentView
    let frames = f.roots.map(\.frame)
    var source = 0
    for selected in [1, 2, 0, 2, 1, 0] {
      XCTAssertTrue(f.shells[selected].presentSpace(from: f.shells[source], direction: selected < source ? -1 : 1))
      for index in 0..<3 {
        XCTAssertEqual(f.shells[index].isSpacePresented, index == selected)
        XCTAssertEqual(f.roots[index].isHidden, index != selected)
        XCTAssertEqual(f.roots[index].isAccessibilityHidden(), index != selected)
        XCTAssertTrue(f.roots[index].window === f.window)
        f.shells[index].update(state: f.states[index], animated: false)
        XCTAssertEqual(f.roots[index].isHidden, index != selected, "Background projection cannot reveal a hidden profile")
      }
      XCTAssertTrue(f.window.contentView === content)
      XCTAssertEqual(f.roots.map(\.frame), frames)
      XCTAssertFalse(f.window.isVisible, "Tests never order a window on the desktop")
      source = selected
    }
  }

  func testStaleSourceAndForeignWindowCannotReplaceThePresentedSpace() throws {
    let a = try Fixture(), b = try Fixture(); defer { a.close(); b.close() }
    XCTAssertFalse(a.shells[1].presentSpace(from: b.shells[0], direction: 1))
    XCTAssertTrue(a.shells[1].presentSpace(from: a.shells[0], direction: 1))
    XCTAssertFalse(a.shells[2].presentSpace(from: a.shells[0], direction: 1))
    XCTAssertTrue(a.shells[1].isSpacePresented)
    XCTAssertFalse(a.shells[2].isSpacePresented)
  }

  func testWarmSpaceReusesCompletedLayoutButInheritedSidebarChangesRelayout() throws {
    let f = try Fixture(); defer { f.close() }
    let target = f.shells[1]
    XCTAssertTrue(target.presentSpace(from: f.shells[0], direction: 1))
    XCTAssertEqual(target.spaceLayoutReuseCount, 1)
    XCTAssertTrue(f.shells[0].presentSpace(from: target, direction: -1))
    XCTAssertTrue(f.shells[0].requestSidebarToggleFromShortcut())
    XCTAssertTrue(target.presentSpace(from: f.shells[0], direction: 1))
    XCTAssertEqual(target.spaceLayoutReuseCount, 1, "Inherited collapse must update geometry")
    XCTAssertTrue(f.shells[0].presentSpace(from: target, direction: -1))
    XCTAssertTrue(target.presentSpace(from: f.shells[0], direction: 1))
    XCTAssertEqual(target.spaceLayoutReuseCount, 2, "The completed collapsed layout is reusable")
  }

  func testSwipeRevealsBothNeighborsAtTheLatestSidebarWidth() throws {
    let f = try Fixture(); defer { f.close() }
    let host = RadiusNativeSpacePageHost.forWindow(f.window)
    XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let content = try XCTUnwrap(f.window.contentView)
    func activeResizeHandle() throws -> RadiusNativeSidebarResizeHandle {
      try XCTUnwrap(descendants(content).compactMap { $0 as? RadiusNativeSidebarResizeHandle }
        .first { !$0.isHiddenOrHasHiddenAncestor })
    }
    let pages = descendants(host.surface).compactMap { $0 as? RadiusNativeSpacePageView }
      .filter { $0.stationaryElements != nil }
    let source = try XCTUnwrap(pages.first { $0.acceptsSpaceInput })
    func mouse(_ type: NSEvent.EventType, x: CGFloat) throws -> NSEvent {
      try XCTUnwrap(NSEvent.mouseEvent(with: type, location: .init(x: x, y: 100),
        modifierFlags: [], timestamp: 0, windowNumber: f.window.windowNumber, context: nil,
        eventNumber: 1, clickCount: 1, pressure: 1))
    }

    func resize(_ handle: RadiusNativeSidebarResizeHandle, to width: CGFloat) throws {
      handle.mouseDown(with: try mouse(.leftMouseDown, x: handle.sidebarWidth))
      handle.mouseDragged(with: try mouse(.leftMouseDragged, x: width))
      handle.mouseUp(with: try mouse(.leftMouseUp, x: width))
      XCTAssertEqual(handle.sidebarWidth, width)
    }
    func tabRowWidth(in page: RadiusNativeSpacePageView) throws -> CGFloat {
      try XCTUnwrap(descendants(page).compactMap { $0 as? RadiusNativeTabRowView }.first).frame.width
    }
    func checkSwipe(translation: CGFloat) throws {
      host.trackSwipe(from: source, spaces: f.states[1].spaces, translation: translation)
      defer { host.cancelSwipe(from: source, animated: false) }
      let visiblePages = pages.filter { !$0.isHidden }
      XCTAssertEqual(visiblePages.count, 3)
      let sourceRowWidth = try tabRowWidth(in: source)
      for page in visiblePages {
        XCTAssertEqual(page.bounds.width, source.bounds.width)
        XCTAssertEqual(try tabRowWidth(in: page), sourceRowWidth)
      }
    }

    let handle = try activeResizeHandle()
    for width in [handle.maximumWidth, handle.minimumWidth, handle.maximumWidth - 10] {
      try resize(handle, to: width)
      XCTAssertTrue(pages.allSatisfy { $0.bounds.width == source.bounds.width },
        "Finishing a resize prepares both neighbors before a gesture arrives")
      try checkSwipe(translation: -120)
      try checkSwipe(translation: 120)
    }

    // From an edge, only the next page is prepared on mouse-up. The page
    // beyond it must still render at the right width when it becomes adjacent.
    XCTAssertTrue(f.shells[0].presentSpace(from: f.shells[1], direction: -1))
    let edgeHandle = try activeResizeHandle()
    try resize(edgeHandle, to: edgeHandle.minimumWidth)
    XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
    XCTAssertEqual(pages.filter { $0.bounds.width != source.bounds.width }.count, 1)
    try checkSwipe(translation: -120)

    // A fullscreen neighbor skips resize preparation and joins the held swipe
    // during its first layout after leaving fullscreen.
    let neighbor = f.shells[2]
    let neighborState = f.states[2]
    func updateNeighbor(fullscreen: Bool, revision: Int) {
      neighbor.update(state: .init(revision: revision, nativeRevision: revision,
        nativeLayoutRevision: revision, shellId: neighborState.shellId, spaces: neighborState.spaces,
        activeTabId: neighborState.activeTabId, sidebarWidth: neighborState.sidebarWidth,
        contentFullscreen: fullscreen, tabs: neighborState.tabs), animated: false)
    }
    let neighborPage = try XCTUnwrap(pages.first { page in
      descendants(page).compactMap { $0 as? RadiusNativeTabRowView }
        .contains { $0.item.tabIds == [neighborState.activeTabId] }
    })
    updateNeighbor(fullscreen: true, revision: 2)
    try resize(handle, to: handle.maximumWidth)
    host.trackSwipe(from: source, spaces: f.states[1].spaces, translation: -120)
    defer { host.cancelSwipe(from: source, animated: false) }
    XCTAssertTrue(neighborPage.isHidden)
    updateNeighbor(fullscreen: false, revision: 3)
    XCTAssertFalse(neighborPage.isHidden)
    XCTAssertEqual(neighborPage.bounds.width, source.bounds.width)
    XCTAssertEqual(try tabRowWidth(in: neighborPage), try tabRowWidth(in: source))
  }

  func testSwipeIntoParkedSpaceShowsCommittedReorderOnFirstSample() throws {
    let f = try Fixture(); defer { f.close() }
    let host = RadiusNativeSpacePageHost.forWindow(f.window)
    let first = RadiusNativeTab(tabId: 1, title: "First", active: true)
    let second = RadiusNativeTab(tabId: 10, title: "Second")
    let third = RadiusNativeTab(tabId: 11, title: "Third")
    let original = RadiusNativeBrowserShellState(revision: 2, nativeRevision: 2,
      nativeLayoutRevision: 2, shellId: f.states[0].shellId, spaces: f.states[0].spaces,
      activeTabId: 1, sidebarWidth: 260, tabs: [first, second, third])
    let reordered = RadiusNativeBrowserShellState(revision: 3, nativeRevision: 3,
      nativeLayoutRevision: 3, shellId: original.shellId, spaces: original.spaces,
      activeTabId: 1, sidebarWidth: 260, tabs: [third, first, second])
    f.shells[0].update(state: original, animated: false)

    func descendants(_ view: NSView) -> [NSView] { view.subviews.flatMap { [$0] + descendants($0) } }
    let source = try XCTUnwrap(descendants(host.surface).compactMap { $0 as? RadiusNativeSpacePageView }
      .first { $0.acceptsSpaceInput })
    let rows = descendants(source).compactMap { $0 as? RadiusNativeTabRowView }
    func presentedOrder() -> [Int] {
      rows.sorted { $0.frame.minY < $1.frame.minY }.flatMap { $0.item.tabIds }
    }
    XCTAssertEqual(presentedOrder(), [1, 10, 11])

    XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
    XCTAssertTrue(source.isHidden)
    f.shells[0].debugSetReducedMotion(false)
    // Native can deliver the committed order after the outgoing page has parked.
    f.shells[0].update(state: reordered)
    let neighbor = try XCTUnwrap(descendants(host.surface).compactMap { $0 as? RadiusNativeSpacePageView }
      .first { $0.acceptsSpaceInput })
    host.trackSwipe(from: neighbor, spaces: f.states[1].spaces, translation: 120)
    XCTAssertFalse(source.isHidden)
    XCTAssertEqual(presentedOrder(), [11, 1, 10])

    let updatedDuringSwipe = RadiusNativeBrowserShellState(revision: 4, nativeRevision: 4,
      nativeLayoutRevision: 4, shellId: original.shellId, spaces: original.spaces,
      activeTabId: 1, sidebarWidth: 260, tabs: [third, second, first])
    f.shells[0].update(state: updatedDuringSwipe)
    XCTAssertEqual(presentedOrder(), [11, 10, 1], "A held swipe must reflect a newer commit")
    XCTAssertTrue(f.shells[0].presentSpace(from: f.shells[1], direction: -1))
    XCTAssertEqual(presentedOrder(), [11, 10, 1])
  }

  func testWarmSpaceRetainsHiddenTabUpdatesAndInvalidatesChangedBounds() throws {
    let f = try Fixture(); defer { f.close() }
    let target = f.shells[1]
    let updated = RadiusNativeBrowserShellState(revision: 2, nativeRevision: 2,
      nativeLayoutRevision: 2, shellId: "space-1", spaces: f.states[1].spaces,
      activeTabId: 22, sidebarWidth: 260,
      tabs: [.init(tabId: 22, title: "Updated hidden tab", url: "about:blank", active: true)])
    target.update(state: updated, animated: false)
    XCTAssertTrue(target.presentSpace(from: f.shells[0], direction: 1))
    XCTAssertEqual(target.state.activeTabId, 22)
    XCTAssertEqual(target.spaceLayoutReuseCount, 1)
    XCTAssertTrue(f.shells[0].presentSpace(from: target, direction: -1))
    f.roots[1].bounds.size.width -= 100
    XCTAssertTrue(target.presentSpace(from: f.shells[0], direction: 1))
    XCTAssertEqual(target.spaceLayoutReuseCount, 1, "Resized roots cannot reuse old geometry")
  }

  func testRetainedChromeCanReturnToItsOwnWindowWithoutReplacingItsController() throws {
    let f = try Fixture(), home = try Fixture(); defer { f.close(); home.close() }
    let shell = f.shells[1]
    let root = f.roots[1]
    let container = try XCTUnwrap(home.window.contentView)
    XCTAssertTrue(shell.rehost(to: container))
    XCTAssertTrue(root.window === home.window)
    XCTAssertTrue(shell.isSpacePresented)
    shell.update(state: f.states[1], animated: false)
    XCTAssertFalse(root.isHidden)
    XCTAssertTrue(shell.requestSidebarToggleFromShortcut())
    XCTAssertFalse(f.intents.isEmpty)
    XCTAssertTrue(shell.rehost(to: try XCTUnwrap(f.window.contentView)))
    XCTAssertTrue(root.window === f.window)
    XCTAssertFalse(f.window.isVisible)
    XCTAssertFalse(home.window.isVisible)
  }

  func testRehostRejectsUnattachedViewWithoutDetachingExistingChrome() throws {
    let f = try Fixture(); defer { f.close() }
    XCTAssertFalse(f.shells[0].rehost(to: NSView(frame: .zero)))
    XCTAssertTrue(f.roots[0].window === f.window)
    XCTAssertTrue(f.shells[0].isSpacePresented)
  }

  func testInactiveShellRejectsShortcutsAndDoesNotEmitCommands() throws {
    let f = try Fixture(); defer { f.close() }
    for shell in f.shells.dropFirst() {
      XCTAssertFalse(shell.openTabSearchFromShortcut(allowCollapsedSidebarReveal: true))
      XCTAssertFalse(shell.requestSplitMenuFromShortcut())
      XCTAssertFalse(shell.requestSidebarToggleFromShortcut())
      XCTAssertEqual(shell.debugPendingCommandCount, 0)
    }
    XCTAssertTrue(f.intents.isEmpty)
    XCTAssertTrue(f.shells[1].presentSpace(from: f.shells[0], direction: 1))
    XCTAssertFalse(f.shells[0].requestSidebarToggleFromShortcut())
    XCTAssertTrue(f.shells[1].requestSidebarToggleFromShortcut())
    XCTAssertFalse(f.intents.isEmpty)
  }

  func testRetainedPagesRemainBelowTheSelectedNativeOverlayAndExposeOnlySelectedAX() throws {
    let f = try Fixture(); defer { f.close() }
    let container = try XCTUnwrap(f.window.contentView)
    let pageHost = try XCTUnwrap(container.subviews.first { $0.identifier?.rawValue == "radius.space.page-host" })
    let overlays = try f.states.map { state in
      try XCTUnwrap(container.subviews.first { $0.identifier?.rawValue == "radius.space.overlays.\(state.shellId)" })
    }
    for overlay in overlays {
      XCTAssertGreaterThan(overlay.layer?.zPosition ?? 0, pageHost.layer?.zPosition ?? 0)
      XCTAssertTrue(overlay.subviews.contains { $0 is RadiusNativeOmniboxEditorView })
      XCTAssertEqual(overlay.frame, container.bounds)
      XCTAssertTrue((f.window.accessibilityChildren() ?? []).contains { ($0 as AnyObject) === overlay })
    }
    var previous = 0
    for selected in [1, 2, 0] {
      XCTAssertTrue(f.shells[selected].presentSpace(from: f.shells[previous], direction: 1))
      XCTAssertEqual(pageHost.accessibilityChildren()?.count, 1)
      for index in 0..<3 {
        XCTAssertEqual(overlays[index].isHidden, index != selected)
        XCTAssertEqual(overlays[index].isAccessibilityHidden(), index != selected)
      }
      previous = selected
    }
  }

  func testDrawerTranslationDoesNotResettleOrRelayoutRetainedPages() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let root = try XCTUnwrap(window.contentView)
    let home = NSView(frame: .init(x: 0, y: 0, width: 290, height: 700))
    root.addSubview(home)
    let host = RadiusNativeSpacePageHost()
    let pages = (0..<8).map { _ in RadiusNativeSpacePageView(frame: home.bounds) }
    for (index, page) in pages.enumerated() { host.register(page, in: home, presented: index == 0) }
    defer { pages.forEach { host.unregister($0) } }
    var resets = 0
    for page in pages { page.onCreationTranslation = { _ in resets += 1 } }
    let frames = pages.map(\.frame)
    let containers = pages.map { $0.superview!.frame }
    let start = host.surface.frame
    for x in [-40.0, -100, -180, -100, 0] {
      home.setFrameOrigin(.init(x: x, y: 0))
      host.update(pages[0], eligible: true)
      XCTAssertEqual(host.surface.frame, start.offsetBy(dx: x, dy: 0))
      XCTAssertEqual(pages.map(\.frame), frames)
      XCTAssertEqual(pages.map { $0.superview!.frame }, containers)
      XCTAssertTrue(host.surface.acceptsPageInput)
    }
    XCTAssertEqual(resets, 0, "Translation must not refresh every retained Space's header and backdrop")
    XCTAssertTrue(host.select(pages[1], direction: 1, animated: true))
    home.setFrameOrigin(.init(x: -20, y: 0))
    host.update(pages[1], eligible: true)
    XCTAssertFalse(host.isAnimating, "Moving the drawer still settles an interrupted Space swipe")
    XCTAssertTrue(host.surface.acceptsPageInput)
    home.setFrameSize(.init(width: 320, height: 700))
    host.update(pages[1], eligible: true)
    XCTAssertEqual(host.surface.frame.width, 320)
    XCTAssertEqual(pages[1].frame.width, 320)
    XCTAssertTrue(pages.allSatisfy { $0.superview!.frame.width == 320 })
  }

  func testPersistentPagesNeverLeaveTheirContainerDuringMotionOrReversal() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 260, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let container = try XCTUnwrap(window.contentView)
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    let host = RadiusNativeSpacePageHost(clock: clock)
    let homes = (0..<3).map { _ in NSView(frame: container.bounds) }
    let pages = homes.map { home -> RadiusNativeSpacePageView in
      container.addSubview(home)
      let page = RadiusNativeSpacePageView(frame: home.bounds)
      home.addSubview(page)
      for i in 0..<200 {
        let row = NSTextField(labelWithString: "Retained \(i)")
        row.frame = .init(x: 8, y: 88 + i * 36, width: 220, height: 32)
        page.addSubview(row)
      }
      return page
    }
    defer { pages.forEach { host.unregister($0) }; window.close() }
    for i in 0..<3 { host.register(pages[i], in: homes[i], presented: i == 0) }
    XCTAssertFalse(pages[0].isHidden, "Registering a new background profile cannot blank the current page")
    XCTAssertTrue(pages[1].isHidden && pages[2].isHidden)
    let parents = pages.map(\.superview), children = pages.map(\.subviews)
    var finishes = 0
    XCTAssertTrue(host.select(pages[1], direction: 1, animated: true, onFinish: { finishes += 1 }))
    XCTAssertFalse(host.surface.acceptsPageInput)
    now = 0.02; clock.advance()
    let position = host.position
    XCTAssertEqual(position, 0.578125, accuracy: 0.0001)
    XCTAssertEqual(host.surface.track.frame.origin, .zero, "Display ticks must not mutate the AppKit view tree")
    XCTAssertEqual(host.surface.track.layer?.sublayerTransform.m41 ?? 0, -position * host.surface.bounds.width, accuracy: 0.001)
    XCTAssertTrue(host.select(pages[0], direction: -1, animated: true, onFinish: { finishes += 1 }))
    XCTAssertEqual(host.position, position, "Reversal starts at the current live position")
    now = 0.04; clock.advance()
    XCTAssertLessThan(host.position, position)
    XCTAssertTrue(host.select(pages[2], direction: 1, animated: true, onFinish: { finishes += 1 }))
    now = 0.12; clock.advance()
    host.settle()
    XCTAssertFalse(host.isAnimating)
    XCTAssertEqual(host.surface.track.layer?.sublayerTransform.m41, 0)
    XCTAssertEqual(host.surface.track.frame.minX, -host.position * host.surface.bounds.width)
    XCTAssertTrue(host.surface.acceptsPageInput)
    XCTAssertEqual(finishes, 3)
    for i in 0..<3 {
      XCTAssertTrue(pages[i].superview === parents[i])
      XCTAssertEqual(pages[i].subviews, children[i])
      XCTAssertTrue(pages[i].window === window)
      XCTAssertEqual(pages[i].isHidden, i != 2)
      XCTAssertEqual(pages[i].isAccessibilityHidden(), i != 2)
    }
    XCTAssertEqual(clock.activeCount, 0)
    XCTAssertFalse(window.isVisible)
    XCTAssertTrue(host.select(pages[1], direction: -1, animated: true))
    homes[1].setFrameSize(.init(width: 300, height: 600))
    host.update(pages[1], eligible: true)
    XCTAssertFalse(host.isAnimating, "Resize settles immediately without reparenting")
    XCTAssertEqual(host.surface.frame.width, 300)
    XCTAssertTrue(pages[1].superview === parents[1])
    XCTAssertTrue(host.select(pages[0], direction: -1, animated: false))
    XCTAssertFalse(host.isAnimating, "Reduced Motion has no delayed cleanup")
    host.update(pages[0], eligible: false)
    XCTAssertTrue(host.surface.isHidden)
    host.update(pages[0], eligible: true)
    XCTAssertFalse(host.surface.isHidden)
  }

  func testFingerTrackingReversalCancellationAndSelectionKeepOneContinuousStrip() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 260, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let home = try XCTUnwrap(window.contentView)
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    let host = RadiusNativeSpacePageHost(clock: clock)
    let pages = (0..<3).map { _ in RadiusNativeSpacePageView(frame: home.bounds) }
    let ids = ["left", "middle", "right"]
    let spaces = ids.map { RadiusNativeSpace(id: $0, name: $0, color: "#7788aa", active: $0 == "middle") }
    let footers = pages.indices.map { index in
      let footer = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 100, height: 32))
      footer.update(spaces: spaces.map {
        .init(id: $0.id, name: $0.name, color: $0.color, active: $0.id == ids[index])
      }, dark: false)
      home.addSubview(footer); footer.layoutSubtreeIfNeeded()
      return footer
    }
    let backdrops = ids.indices.map { index in
      let backdrop = RadiusNativeWindowBackdropView(frame: home.bounds)
      backdrop.updateSpaceLook(.init(appearance: "inherit",
        colors: [.init(hex: ["#FF0000", "#00FF00", "#0000FF"][index], x: 0.5, y: 0.5)],
        glass: true, transparency: 1, grain: 0.1, shiftWithTabs: false,
        takeSiteColor: false, drawings: "none"), dark: false)
      return backdrop
    }
    let dots = footers.map { ($0.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton } }
    func widths(_ index: Int) -> [CGFloat] { dots[index].map { $0.dot.frame.width } }
    defer { pages.forEach { host.unregister($0) }; window.close() }
    for i in pages.indices {
      home.addSubview(pages[i])
      host.register(pages[i], in: home, presented: i == 1, spacesView: footers[i], backdrop: backdrops[i])
      host.update(pages[i], eligible: true, spaceId: ids[i])
    }
    let parents = pages.map(\.superview)
    for translation: CGFloat in [-20, -90, -30, 25, 0] {
      host.trackSwipe(from: pages[1], spaces: spaces, translation: translation)
      XCTAssertEqual(host.position, -translation / 260, accuracy: 0.001)
      XCTAssertEqual(host.surface.track.layer?.sublayerTransform.m41 ?? 0, translation, accuracy: 0.001)
      XCTAssertTrue(host.isInteracting)
      XCTAssertFalse(host.isAnimating, "Finger tracking has no animation clock or input delay")
      XCTAssertFalse(host.surface.acceptsPageInput)
      XCTAssertTrue(pages.allSatisfy { !$0.isHidden && $0.isAccessibilityHidden() })
      XCTAssertEqual(pages.map(\.superview), parents)
      let fraction = abs(translation) / 260
      let destination = translation > 0 ? 0 : 2
      let samples = backdrops[1].spacePresentationView.samples
      XCTAssertEqual(samples.first { $0.appearance == backdrops[1].spaceAppearance }?.weight ?? 0,
        1 - fraction, accuracy: 0.001)
      XCTAssertEqual(samples.first { $0.appearance == backdrops[destination].spaceAppearance }?.weight ?? 0,
        fraction, accuracy: 0.001)
      XCTAssertEqual(backdrops[0].spacePresentationView.samples, samples)
      XCTAssertEqual(backdrops[2].spacePresentationView.samples, samples)
      XCTAssertEqual(widths(1)[1], 8 - 2 * fraction, accuracy: 0.001)
      XCTAssertEqual(widths(1)[destination], 6 + 2 * fraction, accuracy: 0.001)
      XCTAssertEqual(widths(0), widths(1), "Retained footers must agree before presentation handoff")
      XCTAssertEqual(widths(2), widths(1))
      XCTAssertTrue(dots[1][1].isAccessibilitySelected(), "A peek cannot commit selection")
      XCTAssertTrue(dots.flatMap { $0 }.allSatisfy { ($0.dot.animationKeys() ?? []).isEmpty },
        "Dot presentation must not acquire a second animation clock")
    }
    host.trackSwipe(from: pages[1], spaces: spaces, translation: -60)
    let heldWidths = widths(1)
    now += 1; clock.advance()
    XCTAssertEqual(widths(1), heldWidths, "Pausing fingers keeps the exact intermediate sizes")
    host.cancelSwipe(from: pages[1], animated: true)
    XCTAssertTrue(host.isAnimating)
    now += 0.02; clock.advance()
    let interruptedPosition = host.position
    let interruptedWidths = widths(1)
    let interruptedPaint = backdrops[1].spacePresentationView.samples
    host.trackSwipe(from: pages[1], spaces: spaces, translation: 0)
    XCTAssertEqual(host.position, interruptedPosition, "A new swipe takes over the live settling position")
    XCTAssertEqual(widths(1), interruptedWidths)
    XCTAssertEqual(backdrops[1].spacePresentationView.samples, interruptedPaint)
    host.trackSwipe(from: pages[1], spaces: spaces, translation: 0, releaseVelocity: 0)
    host.cancelSwipe(from: pages[1], animated: true)
    now += 0.05; clock.advance()
    XCTAssertEqual(host.position, interruptedPosition * 0.5344, accuracy: 0.001,
      "Lifting from rest leaves about half the return travel after 50 ms")
    now += 0.3; clock.advance()
    XCTAssertEqual(host.position, 0)
    XCTAssertTrue(host.surface.acceptsPageInput)
    XCTAssertFalse(pages[1].isHidden)
    XCTAssertTrue(pages[0].isHidden && pages[2].isHidden)
    XCTAssertEqual(widths(1), [6, 8, 6])

    host.trackSwipe(from: pages[1], spaces: spaces, translation: -80, releaseVelocity: -900)
    let releasePosition = host.position
    let releaseWidths = widths(1)
    let releasePaint = backdrops[1].spacePresentationView.samples
    XCTAssertTrue(host.select(pages[2], direction: 1, animated: true))
    XCTAssertEqual(backdrops[2].spacePresentationView.samples, releasePaint)
    XCTAssertEqual(host.position, releasePosition, "Selection continues at the finger's release position")
    XCTAssertEqual(widths(2), releaseWidths, "Incoming footer must not jump to fully selected on release")
    now += 0.02; clock.advance()
    // At 20 ms the measured release speed carries the strip beyond the
    // zero-velocity spring, while leaving visible travel for the next frames.
    XCTAssertEqual(host.position, 0.4356, accuracy: 0.002)
    XCTAssertGreaterThan(widths(2)[2], releaseWidths[2])
    XCTAssertLessThan(widths(2)[2], 8)
    now += 0.3; clock.advance()
    XCTAssertEqual(host.position, 1)
    XCTAssertFalse(pages[2].isHidden)
    XCTAssertTrue(pages[0].isHidden && pages[1].isHidden)
    XCTAssertEqual(widths(2), [6, 6, 8])
    XCTAssertTrue(backdrops.allSatisfy { $0.spacePresentationView.samples.isEmpty })
    host.trackSwipe(from: pages[2], spaces: spaces, translation: -80)
    XCTAssertEqual(host.position, 0, "Last space cannot reveal an empty slot")
    host.trackSwipe(from: pages[2], spaces: spaces, translation: 80)
    XCTAssertEqual(host.position, -80 / 260, accuracy: 0.001)
    XCTAssertEqual(widths(2)[1], 6 + 2 * 80 / 260, accuracy: 0.001)
    host.cancelSwipe(from: pages[2], animated: false)
    XCTAssertFalse(host.isInteracting)
    XCTAssertFalse(host.isAnimating, "Reduced Motion cancels without delayed cleanup")
    XCTAssertTrue(host.surface.acceptsPageInput)
    XCTAssertEqual(widths(2), [6, 6, 8])
    XCTAssertTrue(backdrops.allSatisfy { $0.spacePresentationView.samples.isEmpty })
    XCTAssertFalse(window.isVisible)
  }

  func testCreationEdgeResistsTracksReversesAndCommitsWithoutMovingSavedSelection() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 260, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let home = try XCTUnwrap(window.contentView)
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    let host = RadiusNativeSpacePageHost(clock: clock)
    let left = RadiusNativeSpacePageView(frame: home.bounds)
    let last = RadiusNativeSpacePageView(frame: home.bounds)
    let draft = RadiusNativeSpacePageView(frame: home.bounds)
    var headerX: CGFloat = 0
    last.onCreationTranslation = { headerX = $0 }
    let spaces = ["left", "last"].map {
      RadiusNativeSpace(id: $0, name: $0, color: "#7788aa", active: $0 == "last")
    }
    let footer = RadiusNativeSpacesView(frame: .init(x: 0, y: 0, width: 100, height: 32))
    footer.update(spaces: spaces, dark: false)
    home.addSubview(footer); footer.layoutSubtreeIfNeeded()
    let dots = (footer.accessibilityChildren() ?? []).compactMap { $0 as? RadiusNativeSpaceButton }
    let backdrop = RadiusNativeWindowBackdropView(frame: home.bounds)
    backdrop.updateTheme(.init(accentColor: .rgb255(120, 100, 210)), dark: false)
    for page in [left, last, draft] {
      home.addSubview(page)
      host.register(page, in: home, presented: page === last, spacesView: page === last ? footer : nil,
        backdrop: page === last ? backdrop : nil)
    }
    host.update(left, eligible: true, spaceId: "left")
    host.update(last, eligible: true, spaceId: "last")
    host.configureCreationEdge(dark: false, accent: .systemBlue)
    defer { [left, last, draft].forEach { host.unregister($0) }; window.close() }

    let excess = host.trackSwipe(from: last, spaces: spaces, translation: -164.516129,
      allowsSpaceCreation: true)
    XCTAssertEqual(excess, 22.5, accuracy: 0.00001)
    XCTAssertEqual(host.position * 260, excess, accuracy: 0.00001)
    XCTAssertEqual(headerX, -excess, accuracy: 0.00001, "Search header follows the elastic page exactly")
    XCTAssertFalse(host.creationEdge.isHidden)
    XCTAssertNil(host.creationEdge.hitTest(.init(x: 20, y: 20)), "The cue cannot intercept controls")
    XCTAssertTrue(draft.isHidden, "Dragging reveals an affordance without opening the draft")
    XCTAssertTrue(dots[1].isAccessibilitySelected())
    XCTAssertEqual(dots.map { $0.dot.frame.width }, [6, 8], "Overdrag keeps the saved selection dot whole")
    let heldPosition = host.position
    now += 3; clock.advance()
    XCTAssertEqual(host.position, heldPosition, "A held overdrag has no animation or autonomous commit")
    XCTAssertTrue(host.isInteracting)
    XCTAssertFalse(host.isAnimating)
    XCTAssertTrue(draft.isHidden)

    XCTAssertEqual(host.trackSwipe(from: last, spaces: spaces, translation: 0, allowsSpaceCreation: true), 0)
    XCTAssertEqual(host.position, 0)
    XCTAssertTrue(host.creationEdge.isHidden)
    host.trackSwipe(from: last, spaces: spaces, translation: 60, allowsSpaceCreation: true)
    XCTAssertEqual(host.position, -60 / 260, accuracy: 0.00001, "Reversal can continue to the previous saved Space")
    XCTAssertTrue(host.creationEdge.isHidden)
    host.cancelSwipe(from: last, animated: false)
    XCTAssertEqual(host.position, 0)
    XCTAssertTrue(host.creationEdge.isHidden)
    XCTAssertTrue(draft.isHidden)

    host.trackSwipe(from: last, spaces: spaces, translation: -180, allowsSpaceCreation: true)
    host.cancelSwipe(from: last, animated: true)
    now += 0.02; clock.advance()
    let settlingPosition = host.position
    host.trackSwipe(from: last, spaces: spaces, translation: 0, allowsSpaceCreation: true)
    XCTAssertEqual(host.position, settlingPosition, accuracy: 0.00001,
      "A new gesture adopts elastic settling without applying resistance twice")
    host.cancelSwipe(from: last, animated: false)

    host.trackSwipe(from: last, spaces: spaces, translation: -180, allowsSpaceCreation: true)
    let releasePosition = host.position
    var arrived = false
    XCTAssertTrue(host.select(draft, direction: 1, animated: true, targetSlot: 1, motion: .creation,
      onFinish: { arrived = true }))
    XCTAssertEqual(host.position, releasePosition, "The draft continues from the visible release position")
    XCTAssertFalse(host.creationEdge.isHidden, "The released cue must not disappear on the first frame")
    now += 0.08; clock.advance()
    XCTAssertTrue(host.isAnimating, "Full-page creation has a longer settling tail than short feedback")
    XCTAssertFalse(arrived, "Focus/completion waits until the page lands")
    XCTAssertEqual(backdrop.spacePresentationView.samples.map(\.weight), [1],
      "Sliding into a creation draft must not fade the background glass away")
    XCTAssertEqual(backdrop.glassView.alphaValue, 1)
    XCTAssertGreaterThan(host.position, releasePosition)
    XCTAssertLessThan(host.position, 1)
    XCTAssertEqual(headerX, -host.position * 260, accuracy: 0.00001, "Header and page share the release clock")
    XCTAssertGreaterThan(host.creationEdge.alphaValue, 0)
    XCTAssertLessThan(host.creationEdge.alphaValue, 1)
    now += 0.2; clock.advance()
    XCTAssertTrue(arrived)
    XCTAssertEqual(host.position, 1, "The draft occupies the immediately adjacent slot")
    XCTAssertFalse(draft.isHidden)
    XCTAssertTrue(last.isHidden)
    XCTAssertTrue(host.creationEdge.isHidden)
    XCTAssertFalse(host.isAnimating)
    XCTAssertTrue(host.select(last, direction: -1, animated: true, motion: .creation))
    now += 0.04; clock.advance()
    let reversingPosition = host.position
    XCTAssertTrue(host.select(draft, direction: 1, animated: true, motion: .creation))
    XCTAssertEqual(host.position, reversingPosition, "Reopening interrupts dismissal without a jump")
    now += 0.3; clock.advance()
    var immediate = false
    XCTAssertTrue(host.select(last, direction: -1, animated: false, motion: .creation,
      onFinish: { immediate = true }))
    XCTAssertTrue(immediate, "Reduced Motion completes and focuses immediately")
    XCTAssertEqual(headerX, 0, "Restored search header has no lingering transform")
    XCTAssertFalse(host.isAnimating)
    XCTAssertFalse(window.isVisible)
  }

  func testColdNeighbourKeepsSourceVisibleUntilRealPageArrives() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 260, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let home = try XCTUnwrap(window.contentView)
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    let host = RadiusNativeSpacePageHost(clock: clock)
    let a = RadiusNativeSpacePageView(frame: home.bounds), b = RadiusNativeSpacePageView(frame: home.bounds)
    let spaces = ["a", "b"].map { RadiusNativeSpace(id: $0, name: $0, color: "#7788aa", active: $0 == "a") }
    home.addSubview(a)
    host.register(a, in: home, presented: true); host.update(a, eligible: true, spaceId: "a")
    defer { host.unregister(a); host.unregister(b); window.close() }
    host.trackSwipe(from: a, spaces: spaces, translation: -78)
    XCTAssertEqual(host.position, 0, "Keep actual tabs visible while the neighbour is unavailable")
    XCTAssertEqual(host.swipeTranslation, -78)
    XCTAssertEqual(host.surface.track.subviews.count, 1, "Do not construct a placeholder page")
    XCTAssertTrue(host.isInteracting); XCTAssertFalse(host.isAnimating)
    now += 3; clock.advance()
    XCTAssertEqual(host.position, 0, "Pausing must keep the source visible")
    host.trackSwipe(from: a, spaces: spaces, translation: -160)
    XCTAssertEqual(host.position, 0)
    XCTAssertEqual(RadiusNativeSpaceSwipe.destination(translation: try XCTUnwrap(host.swipeTranslation),
      width: 260, spaces: spaces), "b", "A cold neighbour must still be selectable on release")
    host.trackSwipe(from: a, spaces: spaces, translation: -78)
    home.addSubview(b)
    host.register(b, in: home, presented: false); host.update(b, eligible: true, spaceId: "b")
    XCTAssertFalse(b.isHidden)
    XCTAssertEqual(host.position, 0.3, accuracy: 0.001, "Newly ready page fills the current presentation slot")
    XCTAssertTrue(b.isAccessibilityHidden(), "Preview does not activate its controls")
    host.trackSwipe(from: a, spaces: spaces, translation: -40)
    XCTAssertEqual(host.position, 40 / 260, accuracy: 0.001)
    host.unregister(b)
    XCTAssertEqual(host.position, 0, "A disappearing neighbour reveals the source, never empty space")
    XCTAssertEqual(host.swipeTranslation, -40)
    host.trackSwipe(from: a, spaces: spaces, translation: 0)
    XCTAssertEqual(host.swipeTranslation, 0)
    host.cancelSwipe(from: a, animated: false)
    XCTAssertNil(host.swipeTranslation)
    home.addSubview(b)
    host.register(b, in: home, presented: false)
    XCTAssertTrue(b.isHidden); XCTAssertFalse(a.isHidden)
    XCTAssertEqual(host.surface.accessibilityChildren()?.count, 1)
  }

  func testSameWindowPagerDoesNotWalkOrParkOffscreenRows() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 260, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let container = try XCTUnwrap(window.contentView)
    let a = NSView(frame: container.bounds), b = NSView(frame: container.bounds)
    container.addSubview(a); container.addSubview(b)
    let pa = RadiusNativeSpacePageView(frame: a.bounds), pb = RadiusNativeSpacePageView(frame: b.bounds)
    a.addSubview(pa); b.addSubview(pb)
    let rows = (0..<200).map { i -> NSView in
      let row = NSTextField(labelWithString: "Retained row \(i)")
      row.frame = .init(x: 8, y: 88 + i * 36, width: 220, height: 32)
      pa.addSubview(row); return row
    }
    let clock = RadiusRowAnimationClock(automaticallyDriven: false)
    let transition = RadiusNativeSpaceTransition(clock: clock, isPresented: { _ in false })
    defer { transition.cancel(); window.close() }
    XCTAssertTrue(transition.start(in: b, outgoing: pa, incoming: pb, direction: 1, reducedMotion: false))
    XCTAssertEqual(transition.parkedViewCount, 0)
    XCTAssertTrue(rows.allSatisfy { $0.superview === pa && $0.window === window })
    transition.cancel()
    XCTAssertTrue(pa.superview === a && pb.superview === b)
    XCTAssertEqual(pa.subviews, rows)
  }

  func testWindowHitTestingReachesOnlyThePresentedPageAfterEitherSlideDirection() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 500, height: 700),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    let container = try XCTUnwrap(window.contentView)
    let home = NSView(frame: .init(x: 30, y: 20, width: 260, height: 650))
    container.addSubview(home)
    let pages = (0..<2).map { _ in RadiusNativeSpacePageView(frame: home.bounds) }
    let buttons = pages.map { page -> NSButton in
      let button = NSButton(title: "Interactive page", target: nil, action: nil)
      button.frame = .init(x: 12, y: 150, width: 160, height: 32)
      page.addSubview(button)
      home.addSubview(page)
      return button
    }
    var now = 0.0
    let clock = RadiusRowAnimationClock(now: { now }, automaticallyDriven: false)
    let host = RadiusNativeSpacePageHost(clock: clock)
    defer { pages.forEach { host.unregister($0) }; window.close() }
    for index in pages.indices { host.register(pages[index], in: home, presented: index == 0) }
    for (index, direction, animated) in [(1, 1, true), (0, -1, true), (1, -1, true), (0, 1, false)] {
      XCTAssertTrue(host.select(pages[index], direction: direction, animated: animated))
      if animated {
        XCTAssertNil(host.surface.hitTest(.init(x: host.surface.frame.midX, y: host.surface.frame.midY)),
          "Moving pages cannot receive input")
        now += 0.1; clock.advance()
      }
      let button = buttons[index]
      XCTAssertTrue(button.visibleRect.contains(button.bounds),
        "Settled controls must remain visible to AppKit tracking areas, not only custom hit testing")
      let point = button.convert(.init(x: button.bounds.midX, y: button.bounds.midY), to: container)
      XCTAssertTrue(container.hitTest(point) === button,
        "The visible control must remain clickable after moving to signed slot \(host.position)")
      XCTAssertEqual(host.surface.accessibilityChildren()?.count, 1)
      for local in [CGPoint(x: -1, y: 100), CGPoint(x: 100, y: -1),
        CGPoint(x: host.surface.bounds.maxX + 1, y: 100), CGPoint(x: 100, y: host.surface.bounds.maxY + 1)] {
        XCTAssertNil(host.surface.hitTest(host.surface.convert(local, to: container)), "Keep the fixed viewport's input clip")
      }
      host.update(pages[index], eligible: false)
      XCTAssertFalse(container.hitTest(point) === button, "Hidden/fullscreen pages must not receive input")
      host.update(pages[index], eligible: true)
    }
    XCTAssertFalse(window.isVisible)
  }
}

import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeTabCloseLayoutTests: XCTestCase {
  private func state(ids: [Int], active: Int, pinned: Set<Int> = [], revision: Int,
                     width: Double = 320, titlePrefix: String = "Tab") -> RadiusNativeBrowserShellState {
    .init(revision: revision, nativeRevision: revision, nativeLayoutRevision: revision,
      shellId: "close-layout", activeTabId: active, sidebarWidth: width,
      singlePaneLayout: .init(enabled: true, targetWebContentsId: active),
      tabs: ids.map { .init(tabId: $0, title: "\(titlePrefix) \($0)", url: "https://example.test/\($0)",
        active: $0 == active, pinned: pinned.contains($0)) },
      splitLayout: .init(slots: ids.map { .init(id: "slot-\($0)", root: .leaf(id: "cell-\($0)", tabId: $0)) },
        activeSlotId: "slot-\(active)", focusedCellId: "cell-\(active)"))
  }

  private func descendants(_ view: NSView) -> [NSView] {
    view.subviews.flatMap { [$0] + descendants($0) }
  }

  private func checkClose(ids: [Int], closing: Int, active: Int, nextActive: Int,
                          pinned: Set<Int> = [], bottom: Bool = false, tracking: Int,
                          width: Double = 320, reducedMotion: Bool = false, closingAtTop: Bool = false,
                          secondClose: (tab: Int, nextActive: Int)? = nil) throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 1000, height: 650),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let root = try XCTUnwrap(window.contentView)
    let source = NSView(frame: root.bounds)
    root.addSubview(source)
    let suite = "CloseLayout.\(UUID().uuidString)"
    let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { defaults.removePersistentDomain(forName: suite) }
    var time = 0.0
    let clock = RadiusRowAnimationClock(now: { time }, automaticallyDriven: false)
    let initialState = state(ids: ids, active: active, pinned: pinned, revision: 1, width: width)
    let controller = RadiusNativeBrowserShellController(sourceView: source, state: initialState,
      intentDelivery: .legacyJSON({ _ in }), sidebarPreferenceStore: .init(defaults: defaults),
      motionCoordinator: .init(rowClock: clock))
    controller.debugSetReducedMotion(reducedMotion)
    XCTAssertTrue(controller.attach())
    defer { controller.detach() }
    root.layoutSubtreeIfNeeded()
    time = 1; clock.advance()
    let row = try XCTUnwrap(descendants(root).compactMap { $0 as? RadiusNativeTabRowView }
      .first { $0.item.tabIds == [tracking] })
    let scroll = try XCTUnwrap(row.enclosingScrollView)
    if bottom {
      let document = try XCTUnwrap(scroll.documentView)
      scroll.contentView.scroll(to: .init(x: 0, y: max(0, document.frame.height - scroll.contentView.bounds.height)))
      scroll.reflectScrolledClipView(scroll.contentView)
    }
    if closingAtTop {
      let closingRow = try XCTUnwrap(descendants(root).compactMap { $0 as? RadiusNativeTabRowView }
        .first { $0.item.tabIds == [closing] })
      scroll.contentView.scroll(to: .init(x: 0, y: closingRow.frame.minY))
      scroll.reflectScrolledClipView(scroll.contentView)
    }
    let before = row.convert(row.bounds, to: root)
    var remaining = ids.filter { $0 != closing }
    var remainingPinned = pinned.subtracting([closing])
    var nextState = state(ids: remaining, active: nextActive,
      pinned: remainingPinned, revision: 2, width: width)
    controller.update(state: nextState, animated: true)
    root.layoutSubtreeIfNeeded()
    let immediate = row.convert(row.bounds, to: root)
    if !reducedMotion {
      XCTAssertEqual(immediate, before, "Closing must not jump the parent viewport before row animation starts")
    }
    var positions = [immediate.minY]
    for step in 1...12 {
      time = 1 + Double(step) * 0.01
      clock.advance(); root.layoutSubtreeIfNeeded()
      if step == 2 {
        // Title/loading/chrome updates can arrive between any two frames.
        let frame = row.convert(row.bounds, to: root)
        let documentFrame = scroll.documentView?.frame
        nextState = state(ids: remaining, active: nextActive,
          pinned: remainingPinned, revision: 3, width: width, titlePrefix: "Updated")
        controller.update(state: nextState, animated: false)
        root.layoutSubtreeIfNeeded()
        XCTAssertEqual(row.convert(row.bounds, to: root), frame, "Metadata must not snap the parent or row")
        XCTAssertEqual(scroll.documentView?.frame, documentFrame)
        if let secondClose {
          remaining.removeAll { $0 == secondClose.tab }
          remainingPinned.remove(secondClose.tab)
          nextState = state(ids: remaining, active: secondClose.nextActive,
            pinned: remainingPinned, revision: 4, width: width, titlePrefix: "Updated")
          controller.update(state: nextState, animated: true)
          root.layoutSubtreeIfNeeded()
          XCTAssertEqual(row.convert(row.bounds, to: root), frame, "A rapid close must retarget from its current presentation")
          XCTAssertEqual(scroll.documentView?.frame, documentFrame)
        }
      }
      positions.append(row.convert(row.bounds, to: root).minY)
    }
    let final = try XCTUnwrap(positions.last)
    if reducedMotion { XCTAssertEqual(immediate.minY, final, "Reduced Motion must settle immediately") }
    // NSClipView rounds its scroll origin to backing pixels while rows retain
    // subpixel animation coordinates. Allow that quantization, not a row jump.
    let pixel = 1 / window.backingScaleFactor
    for (a, b) in zip(positions, positions.dropFirst()) {
      XCTAssertGreaterThanOrEqual(b, min(before.minY, final) - pixel / 2 - 0.01)
      XCTAssertLessThanOrEqual(b, max(before.minY, final) + pixel / 2 + 0.01)
      if final >= before.minY { XCTAssertGreaterThanOrEqual(b, a - pixel - 0.01) }
      else { XCTAssertLessThanOrEqual(b, a + pixel + 0.01) }
    }
    let scene = RadiusSidebarSceneBuilder.build(state: nextState, style: .sidebarBrowser)
    XCTAssertEqual(scroll.documentView?.frame.height, scene.scrollContentHeight)
    XCTAssertEqual(clock.activeCount, 0, "The container must not add a second settling animation")
    XCTAssertFalse(window.isVisible)
  }

  func testClosingLastTabAtBottomDoesNotJumpTheScrollOffset() throws {
    try checkClose(ids: Array(1...30), closing: 30, active: 30, nextActive: 29, bottom: true, tracking: 29)
  }

  func testClosingMiddleTabAtBottomDoesNotBounceSurvivingRows() throws {
    try checkClose(ids: Array(1...30), closing: 26, active: 26, nextActive: 27, bottom: true, tracking: 28)
  }

  func testClosingLastPinnedTileDoesNotSnapTheProjectsAndTabs() throws {
    try checkClose(ids: Array(1...5), closing: 1, active: 1, nextActive: 2, pinned: [1], tracking: 3)
  }

  func testClosingAnOrdinaryMiddleTabKeepsItsInitialPresentation() throws {
    try checkClose(ids: Array(1...5), closing: 2, active: 2, nextActive: 3, tracking: 3)
  }

  func testClosingFirstVisibleRowDoesNotScrollForSelectionPadding() throws {
    try checkClose(ids: Array(1...30), closing: 15, active: 15, nextActive: 16,
      tracking: 16, closingAtTop: true)
  }

  func testClosingAtOverflowAndPinnedRowBoundariesAtDifferentWidths() throws {
    for width in [220.0, 420] {
      try checkClose(ids: Array(1...30), closing: 26, active: 26, nextActive: 27,
        bottom: true, tracking: 28, width: width)
      try checkClose(ids: Array(1...15), closing: 9, active: 9, nextActive: 10,
        pinned: Set(1...9), tracking: 12, width: width)
    }
  }

  func testReducedMotionResolvesDocumentAndPinnedContainersImmediately() throws {
    try checkClose(ids: Array(1...30), closing: 30, active: 30, nextActive: 29,
      bottom: true, tracking: 29, reducedMotion: true)
    try checkClose(ids: Array(1...5), closing: 1, active: 1, nextActive: 2,
      pinned: [1], tracking: 3, reducedMotion: true)
  }

  func testRapidClosesRetargetWithoutSnappingOrBouncing() throws {
    try checkClose(ids: Array(1...30), closing: 26, active: 26, nextActive: 27,
      bottom: true, tracking: 29, secondClose: (tab: 27, nextActive: 28))
    try checkClose(ids: Array(1...6), closing: 1, active: 1, nextActive: 2,
      pinned: [1, 2], tracking: 5, secondClose: (tab: 2, nextActive: 3))
  }
}

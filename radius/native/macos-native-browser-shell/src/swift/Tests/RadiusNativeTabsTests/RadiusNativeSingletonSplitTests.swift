import AppKit
import RadiusPaneKit
import XCTest
@testable import RadiusNativeTabs

@MainActor final class RadiusNativeSingletonSplitTests: XCTestCase {
  private final class Canvas: NSView { override var isFlipped: Bool { true } }
  private let bounds = CGRect(x: 300, y: 20, width: 900, height: 700)
  private func machine(enabled: Bool = true, width: CGFloat = 900) -> RadiusNativeSidebarPanePlacement {
    let slot = RadiusNativeTabSlot(id: "s", root: .leaf(id: "c", tabId: 1))
    let rect = CGRect(x: 300, y: 20, width: width, height: 700)
    return .init(state: .init(nativeRevision: 5, nativeLayoutRevision: 7,
      shellId: "singleton", activeTabId: 1, nativeSplitControlEnabled: enabled,
      tabs: [.init(tabId: 1, title: "One"), .init(tabId: 2, title: "Unrelated")]),
      slot: slot, bounds: rect, frames: ["c": rect], source: 1)
  }
  func testSelfDropOffersNewTabNotDuplicateOrOtherSidebarTab() throws {
    for (point, zone, command) in [
      (CGPoint(x: 400, y: 370), PaneDropZone.left, RadiusNativeSplitMenuAction.addRightSplit),
      (.init(x: 1100, y: 370), .right, .addLeftSplit),
      (.init(x: 750, y: 100), .top, .addDownSplit),
      (.init(x: 750, y: 650), .bottom, .addUpSplit),
    ] {
      var placement = machine()
      let original = placement.state
      let drop = try XCTUnwrap(placement.resolve(point))
      let split = try XCTUnwrap(drop.newTabSplit)
      XCTAssertEqual(drop.source, 1); XCTAssertEqual(drop.target, 1)
      XCTAssertEqual(split.command, command)
      XCTAssertEqual(split.zone, zone)
      XCTAssertEqual(split.layoutRevision, 7)
      XCTAssertFalse(split.sourceFrame.intersects(split.companionFrame))
      XCTAssertEqual(split.sourceFrame.width, split.companionFrame.width)
      XCTAssertEqual(split.sourceFrame.height, split.companionFrame.height)
      XCTAssertTrue(bounds.contains(split.sourceFrame)); XCTAssertTrue(bounds.contains(split.companionFrame))
      XCTAssertEqual(placement.state, original, "Hover cannot create a tab or change native order")
    }
  }
  func testSidebarAndTitleUseSameGeometryAndCommitDirection() throws {
    var placement = machine()
    let projection = try RadiusNativePaneKitAdapter.project(slot: placement.slot, revision: 7, focusedCellID: "c")
    let point = CGPoint(x: 1100, y: 300)
    XCTAssertEqual(placement.resolve(point)?.newTabSplit,
      RadiusNativeSingletonSplit.resolve(source: 1, projection: projection, bounds: bounds, point: point, previous: nil))
  }
  func testHandoffAcceptsOnlyRequestedSplitOrderAxisRevisionAndFrames() throws {
    for point in [CGPoint(x: 400, y: 370), .init(x: 1100, y: 370), .init(x: 750, y: 100), .init(x: 750, y: 650)] {
      var placement = machine()
      let split = try XCTUnwrap(placement.resolve(point)?.newTabSplit)
      @MainActor func config(revision: UInt64 = 8, reversed: Bool = false,
        wrongAxis: Bool = false, offset: CGFloat = 0) throws -> RadiusNativePaneDragPresenter.Configuration {
        let source = RadiusNativeTabSlotNode.leaf(id: "source", tabId: 1)
        let companion = RadiusNativeTabSlotNode.leaf(id: "new", tabId: 3)
        let first = split.sourceFirst != reversed
        let vertical = (split.zone == .top || split.zone == .bottom) != wrongAxis
        let slot = RadiusNativeTabSlot(id: "s", root: .split(id: "split",
          axis: vertical ? .vertical : .horizontal,
          children: first ? [source, companion] : [companion, source], sizes: [1, 1]))
        return .init(projection: try RadiusNativePaneKitAdapter.project(slot: slot, revision: revision, focusedCellID: "source"),
          bounds: bounds, panes: ["source": split.sourceFrame.offsetBy(dx: offset, dy: 0), "new": split.companionFrame],
          viewports: [:], titles: [:], dark: false, accentColor: .systemBlue)
      }
      XCTAssertTrue(split.accepts(try config()))
      XCTAssertFalse(split.accepts(try config(revision: 7)))
      XCTAssertFalse(split.accepts(try config(reversed: true)))
      XCTAssertFalse(split.accepts(try config(wrongAxis: true)))
      XCTAssertFalse(split.accepts(try config(offset: 8)))
    }
  }
  func testStationaryMidpointDoesNotToggleSidesOrHaptics() throws {
    var placement = machine()
    let first = try XCTUnwrap(placement.resolve(.init(x: 740, y: 370)))
    for x: CGFloat in [750, 751, 749, 755, 744, 750] {
      XCTAssertEqual(placement.resolve(.init(x: x, y: 370)), first)
    }
    XCTAssertEqual(placement.resolve(.init(x: 770, y: 370))?.newTabSplit?.zone, .right)
  }
  func testHeaderlessTopEdgeIsTargetableButOutsideAndInsufficientSpaceAreNot() {
    var placement = machine()
    XCTAssertEqual(placement.resolve(.init(x: 500, y: 30))?.newTabSplit?.zone, .top)
    XCTAssertNil(placement.resolve(.init(x: 299, y: 300)))
    XCTAssertNil(placement.resolve(.init(x: CGFloat.nan, y: 300)))
    XCTAssertNil(placement.previous)
    var disabled = machine(enabled: false)
    XCTAssertNil(disabled.resolve(.init(x: 500, y: 300)))
    var small = machine(width: 170)
    XCTAssertNil(small.resolve(.init(x: 350, y: 300)))
  }
  func testNewTabDropIsSingleCommitAndCancellationIsInert() throws {
    var placement = machine()
    let split = try XCTUnwrap(placement.resolve(.init(x: 500, y: 300))?.newTabSplit)
    for source in [RadiusNativeDragSession.Source.pane, .sidebar] {
      let session = RadiusNativeDragSession(source: source, tabIDs: [1])
      XCTAssertTrue(session.press()); session.prepare(); XCTAssertTrue(session.prepared())
      XCTAssertTrue(session.accept(.newTabSplit(split)))
      XCTAssertFalse(session.accept(.newTabSplit(split)))
      XCTAssertFalse(session.beginCommit(.window))
      XCTAssertTrue(session.beginCommit(.panes))
      XCTAssertFalse(session.beginCommit(.panes))
      session.committed(); XCTAssertFalse(session.acceptsPointer)
      session.reset(); XCTAssertEqual(session.destination, .content(nil))
    }
  }
  func testPreviewUsesRealBlankPageAndNeverCoversLiveSource() throws {
    var placement = machine()
    let split = try XCTUnwrap(placement.resolve(.init(x: 500, y: 300))?.newTabSplit)
    let root = Canvas(frame: .init(x: 0, y: 0, width: 1300, height: 800))
    let preview = RadiusNativeSingletonSplitPreview(frame: .zero)
    preview.show(split, in: root, dark: false, accent: .systemPurple,
      sourceTab: .init(tabId: 1, title: "Original page"))
    XCTAssertNil(preview.hitTest(.init(x: 20, y: 20)))
    XCTAssertEqual(preview.frame, bounds)
    let blank = try XCTUnwrap(preview.subviews.flatMap(\.subviews).first as? RadiusNativeBlankPageView)
    XCTAssertEqual(blank.convert(blank.bounds, to: root), RadiusNativeSingletonSplitPreview.viewport(in: split.companionFrame))
    XCTAssertEqual(preview.sourceHeader.titleLabel.stringValue, "Original page")
    XCTAssertEqual(preview.companionHeader.titleLabel.stringValue, "New Tab")
    XCTAssertNil(preview.sourceHeader.onPaneDragPress, "Preview headers cannot start another drag")
    XCTAssertEqual(preview.sourceHeader.convert(preview.sourceHeader.bounds, to: root),
      RadiusNativeSplitTitleHeaderGeometry.frame(in: split.sourceFrame))
    XCTAssertEqual(preview.companionHeader.convert(preview.companionHeader.bounds, to: root),
      RadiusNativeSplitTitleHeaderGeometry.frame(in: split.companionFrame))
    XCTAssertNil(preview.layer?.contents, "The source area must not be an enlarged bitmap")
    XCTAssertTrue(blank.subviews.compactMap { ($0 as? NSTextField)?.stringValue }.contains("Room for something new"))
    preview.reset()
    XCTAssertNil(preview.superview); XCTAssertNil(preview.placement)
  }
}

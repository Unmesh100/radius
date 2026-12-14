import CoreGraphics
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeSplitSpacingTests: XCTestCase {
  func testStackedPanesAlignWithNeighborAtEitherSideAndOrientation() throws {
    for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
      for nestedFirst in [false, true] {
        for weights in [[1.0, 1.0], [1.0, 3.0]] {
          let nested = RadiusNativeTabSlotNode.split(id: "nested",
            axis: axis == .horizontal ? .vertical : .horizontal,
            children: [.leaf(id: "b", tabId: 2), .leaf(id: "c", tabId: 3)], sizes: weights)
          let lone = RadiusNativeTabSlotNode.leaf(id: "a", tabId: 1)
          let tree = RadiusNativeTabSlotNode.split(id: "root", axis: axis,
            children: nestedFirst ? [nested, lone] : [lone, nested], sizes: [1, 1])
          let geometry = RadiusNativeSplitPaneGeometryEngine.layoutWithDividers(
            browserCardFrame: CGRect(x: 254, y: 6, width: 946, height: 788),
            splitLayout: .init(slots: [.init(id: "slot", root: tree)]), activeTabId: 3)
          let a = try XCTUnwrap(geometry.panes.first { $0.cellId == "a" })
          let b = try XCTUnwrap(geometry.panes.first { $0.cellId == "b" })
          let c = try XCTUnwrap(geometry.panes.first { $0.cellId == "c" })
          if axis == .horizontal {
            XCTAssertEqual(b.frame.minY, a.frame.minY)
            XCTAssertEqual(c.frame.maxY, a.frame.maxY)
            XCTAssertEqual(b.frame.minX, c.frame.minX)
            XCTAssertEqual(b.frame.maxX, c.frame.maxX)
            XCTAssertEqual(c.frame.minY - b.frame.maxY, 14)
            XCTAssertEqual(nestedFirst ? a.frame.minX - b.frame.maxX : b.frame.minX - a.frame.maxX, 14)
          } else {
            XCTAssertEqual(b.frame.minX, a.frame.minX)
            XCTAssertEqual(c.frame.maxX, a.frame.maxX)
            XCTAssertEqual(b.frame.minY, c.frame.minY)
            XCTAssertEqual(b.frame.maxY, c.frame.maxY)
            XCTAssertEqual(c.frame.minX - b.frame.maxX, 14)
            XCTAssertEqual(nestedFirst ? a.frame.minY - b.frame.maxY : b.frame.minY - a.frame.maxY, 14)
          }
          XCTAssertEqual(geometry.panes.filter(\.focused).map(\.cellId), ["c"])
          XCTAssertEqual(geometry.dividers.count, 2)
          for divider in geometry.dividers {
            XCTAssertEqual(divider.axis == .horizontal ? divider.frame.width : divider.frame.height, 8)
          }
        }
      }
    }
  }

  func testInsetsNeverAccumulateWithDepthOrLiveResizeOverrides() throws {
    for depth in 1...6 {
      for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
        var tree = RadiusNativeTabSlotNode.leaf(id: "deep", tabId: 99)
        for level in (0..<depth).reversed() {
          tree = .split(id: "split-\(level)", axis: axis,
            children: [.leaf(id: "leaf-\(level)", tabId: level), tree], sizes: [1, 1])
        }
        let card = CGRect(x: 254, y: 6, width: 2400, height: 1800)
        let geometry = RadiusNativeSplitPaneGeometryEngine.layoutWithDividers(
          browserCardFrame: card, splitLayout: .init(slots: [.init(id: "slot", root: tree)]),
          activeTabId: 99, sizeOverrides: ["split-0": [1, 3]])
        XCTAssertEqual(geometry.panes.count, depth + 1)
        for pane in geometry.panes {
          if axis == .horizontal {
            XCTAssertEqual(pane.frame.minY, card.minY)
            XCTAssertEqual(pane.frame.maxY, card.maxY)
          } else {
            XCTAssertEqual(pane.frame.minX, card.minX)
            XCTAssertEqual(pane.frame.maxX, card.maxX - 3)
          }
        }
        for pair in zip(geometry.panes, geometry.panes.dropFirst()) {
          let gap = axis == .horizontal
            ? pair.1.frame.minX - pair.0.frame.maxX : pair.1.frame.minY - pair.0.frame.maxY
          XCTAssertEqual(gap, 14, accuracy: 0.000_001)
        }
        let last = try XCTUnwrap(geometry.panes.last)
        XCTAssertEqual(last.frame.maxX, card.maxX - 3)
        XCTAssertEqual(last.frame.maxY, card.maxY)
      }
    }
  }
}

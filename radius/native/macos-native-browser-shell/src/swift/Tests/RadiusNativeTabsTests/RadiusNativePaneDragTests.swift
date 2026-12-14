import AppKit
import RadiusPaneKit
import RadiusBrowserBridge
import XCTest
@testable import RadiusNativeTabs

@MainActor final class RadiusNativePaneDragTests: XCTestCase {
  func testExtractionSingletonRemovesHeaderAndInsetsWithoutChangingReentryStyle() throws {
    let pane = CGRect(x: 300, y: 10, width: 460, height: 700)
    let viewport = CGRect(x: 301, y: 49, width: 458, height: 660)
    let slot = RadiusNativePaneFrameSlot(id: "a", tabID: 1, pane: pane, viewport: viewport)
    let single = CGRect(x: 300, y: 8, width: 960, height: 704)
    XCTAssertEqual(slot.viewport(in: single, headerless: true), single)
    XCTAssertEqual(slot.viewport(in: pane), viewport, "Re-entry uses original split chrome")
    let base = NativeBrowserPaneChrome(titleImage: try headerImage(scale: 2), imageScale: 2,
      headerHeight: 39, cornerRadius: 8, borderWidth: 0, backgroundARGB: 0xffffffff, borderARGB: 0)
    let plain = try RadiusNativePaneDragPresenter.headerlessChrome(base)
    XCTAssertEqual(plain.headerHeight, 0)
    XCTAssertEqual(plain.titleImage.width, 1)
    XCTAssertEqual(NSBitmapImageRep(cgImage: plain.titleImage).colorAt(x: 0, y: 0)?.alphaComponent, 0)
    XCTAssertEqual(base.headerHeight, 39, "Preview does not mutate captured split styling")
    XCTAssertTrue(RadiusNativePaneDragPresenter.isHeaderlessExtraction(destination: .outsideWindow, remainingPaneCount: 1))
    XCTAssertFalse(RadiusNativePaneDragPresenter.isHeaderlessExtraction(destination: .outsideWindow, remainingPaneCount: 2))
    XCTAssertFalse(RadiusNativePaneDragPresenter.isHeaderlessExtraction(destination: .content(nil), remainingPaneCount: 1))
    let sidebar = RadiusNativeDragSession.Destination.sidebar(preview: nil, drop: nil)
    XCTAssertTrue(RadiusNativePaneDragPresenter.isHeaderlessExtraction(destination: sidebar, remainingPaneCount: 1))
    XCTAssertFalse(RadiusNativePaneDragPresenter.isHeaderlessExtraction(destination: sidebar, remainingPaneCount: 2))
    let session = RadiusNativeDragSession()
    XCTAssertTrue(session.press()); session.prepare(); XCTAssertTrue(session.prepared())
    _ = session.accept(sidebar)
    session.returnToSource()
    XCTAssertFalse(RadiusNativePaneDragPresenter.isHeaderlessExtraction(destination: session.destination, remainingPaneCount: 1),
      "Escape restores headers before returning to the original split")
  }
  func testWindowExitHysteresisDoesNotTurnPaneEdgesIntoWindowDrops() {
    let bounds = CGRect(x: 0, y: 0, width: 900, height: 700)
    for point in [CGPoint(x: 899, y: 350), CGPoint(x: 901, y: 350)] {
      XCTAssertFalse(RadiusNativePaneDragPresenter.isOutsideWindow(point, bounds: bounds, previouslyOutside: false))
    }
    XCTAssertTrue(RadiusNativePaneDragPresenter.isOutsideWindow(.init(x: 906, y: 350), bounds: bounds, previouslyOutside: false))
    XCTAssertTrue(RadiusNativePaneDragPresenter.isOutsideWindow(.init(x: 899, y: 350), bounds: bounds, previouslyOutside: true))
    XCTAssertFalse(RadiusNativePaneDragPresenter.isOutsideWindow(.init(x: 890, y: 350), bounds: bounds, previouslyOutside: true))
  }
  func testSidebarPreviewFillsContentAndParksExcludedSurfaceBeyondHost() throws {
    let bounds = CGRect(x: 320, y: 8, width: 960, height: 780)
    let snapshot = try PaneSnapshot(layoutID: "pair", revision: 1,
      root: .split(id: "root", axis: .horizontal, children: [.pane("a"), .pane("b")], weights: [1, 1]),
      focusedPaneID: "a")
    let frames = try RadiusNativePaneDragPresenter.previewFrames(PanePreview.extracting("b", from: snapshot), in: bounds)
    XCTAssertEqual(frames, ["a": bounds], "Collapsed singleton uses the whole committed card, with no split-only inset")
    let original = CGRect(x: 806, y: 11, width: 470, height: 774)
    let parked = RadiusNativePaneDragPresenter.parkedPane(original, outside: .init(x: 0, y: 0, width: 1280, height: 800))
    XCTAssertFalse(parked.intersects(bounds))
    XCTAssertEqual(parked.size, original.size, "Retain the surface at its original size for cancellation")
  }
  private func headerImage(scale: CGFloat) throws -> CGImage {
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 240, height: 36))
    header.update(tab: .init(tabId: 1, title: "Home"), cellId: "a", dark: false,
      splitEnabled: true, closeEnabled: true)
    return try XCTUnwrap(header.dragImage(in: header.bounds, scale: scale))
  }
  func testSidebarExtractionUsesWholeRowAnchorsAndPreservesSectionMembership() throws {
    func row(_ id: String, _ tabs: [Int], _ y: CGFloat, group: String? = nil,
      kind: RadiusTabPresentationKind = .tab) -> RadiusTabPresentationItem {
      .init(id: id, kind: kind, tabIds: tabs, groupId: group, title: id,
        active: false, pinned: false, collapsed: false,
        frame: .init(x: 8, y: y, width: 240, height: 28))
    }
    let bounds = CGRect(x: 0, y: 80, width: 256, height: 400)
    let items = [row("source", [1, 2, 3], 100), row("other", [4, 5], 132),
      row("group", [6], 164, group: "g")]
    for (y, anchor, after) in [(102.0, 2, false), (125.0, 2, true),
                                (135.0, 4, false), (158.0, 4, true)] {
      let drop = try XCTUnwrap(RadiusNativePaneSidebarDrop.resolve(point: .init(x: 100, y: y),
        bounds: bounds, items: items, sourceTabID: 1))
      XCTAssertEqual(drop.targetTabID, anchor)
      XCTAssertEqual(drop.after, after)
      XCTAssertTrue(bounds.contains(drop.marker))
      XCTAssertEqual(drop.marker.height, 2)
    }
    XCTAssertNil(RadiusNativePaneSidebarDrop.resolve(point: .init(x: 100, y: 170),
      bounds: bounds, items: items, sourceTabID: 1), "Cannot silently change group")
    XCTAssertNil(RadiusNativePaneSidebarDrop.resolve(point: .init(x: 300, y: 135),
      bounds: bounds, items: items, sourceTabID: 1))
    XCTAssertNil(RadiusNativePaneSidebarDrop.resolve(point: .init(x: 100, y: 135),
      bounds: bounds, items: items, sourceTabID: 999))
    let grouped = [row("source", [1, 2], 100, group: "g"), row("other", [3], 132, group: "g")]
    XCTAssertNotNil(RadiusNativePaneSidebarDrop.resolve(point: .init(x: 100, y: 145),
      bounds: bounds, items: grouped, sourceTabID: 1))
  }

  func testDragBorderExistsOnlyUntilDropTargetIsCleared() throws {
    let image = try headerImage(scale: 2)
    let base = NativeBrowserPaneChrome(titleImage: image, imageScale: 2, headerHeight: 36,
      cornerRadius: RadiusNativePageCorners.radius, borderWidth: 0,
      backgroundARGB: 0xfffafafa, borderARGB: 0)
    let target = RadiusNativePaneDragPresenter.previewStyle(base, isDropTarget: true,
      accentARGB: 0xffaabbcc, highlightARGB: 0x29aabbcc)
    XCTAssertEqual(target.borderWidth, 2)
    XCTAssertEqual(target.borderARGB, 0xffaabbcc)
    XCTAssertEqual(target.highlightARGB, 0x29aabbcc)
    for previous in [base, target] {
      let settled = RadiusNativePaneDragPresenter.previewStyle(previous, isDropTarget: false,
        accentARGB: 0xffaabbcc, highlightARGB: 0x29aabbcc)
      XCTAssertEqual(settled.borderWidth, 0)
      XCTAssertEqual(settled.borderARGB, 0)
      XCTAssertEqual(settled.highlightARGB, 0)
      XCTAssertTrue(settled.titleImage === image)
      XCTAssertEqual(settled.cornerRadius, base.cornerRadius)
      XCTAssertEqual(settled.backgroundARGB, base.backgroundARGB)
    }
  }
  func testFrozenViewportInsetsFollowEveryAnimatedPaneWithoutChangingIdentity() {
    let pane = CGRect(x: 17, y: 23, width: 501, height: 402)
    let viewport = CGRect(x: 20, y: 59, width: 492, height: 362)
    let slot = RadiusNativePaneFrameSlot(id: "pane-a", tabID: 17, pane: pane, viewport: viewport)
    XCTAssertEqual(slot.viewport(in: pane), viewport)
    XCTAssertEqual(slot.id, "pane-a"); XCTAssertEqual(slot.tabID, 17)
    for step in 0...80 {
      let frame = CGRect(x: 90 + Double(step), y: 70 - Double(step) / 2,
        width: 300 + Double(step), height: 200 + Double(step) * 2)
      XCTAssertEqual(slot.viewport(in: frame), CGRect(x: frame.minX + 3, y: frame.minY + 36,
        width: frame.width - 9, height: frame.height - 40))
    }
    XCTAssertEqual(slot.viewport(in: .init(x: 0, y: 0, width: 1, height: 1)).size,
      CGSize(width: 1, height: 1))
  }
  func testMiniatureReusesTearOutCardAndTracksPointerWithoutRecreation() throws {
    let chrome = RadiusNativePaneDragChrome(frame: .init(x: 0, y: 0, width: 1280, height: 800))
    chrome.prepareMiniature(sourceWindowSize: .init(width: 1280, height: 800))
    let card = try XCTUnwrap(chrome.miniature)
    XCTAssertTrue(String(describing: type(of: card)).contains("RadiusPaneTearOutCard"))
    XCTAssertEqual(card.frame.size, CGSize(width: 210, height: 118))
    XCTAssertTrue(card.isHidden)
    for point in [CGPoint(x: 450, y: 300), CGPoint(x: 910, y: 620)] {
      chrome.pointer = point
      XCTAssertTrue(chrome.miniature === card)
      XCTAssertEqual(card.frame.midX, point.x)
      XCTAssertEqual(card.frame.midY, point.y)
      XCTAssertFalse(card.isHidden)
    }
    chrome.pointer = nil
    XCTAssertTrue(card.isHidden)
    chrome.clearMiniature()
    XCTAssertNil(chrome.miniature)
    XCTAssertNil(card.superview)
  }
  func testMiniatureScreenGeometryCanStraddleEveryWindowEdgeWithoutClamping() {
    let window = CGRect(x: -1200, y: 300, width: 1000, height: 800)
    let size = CGSize(width: 210, height: 118)
    for point in [CGPoint(x: window.midX, y: window.maxY - 8),
                  CGPoint(x: window.midX, y: window.minY + 8),
                  CGPoint(x: window.minX + 8, y: window.midY),
                  CGPoint(x: window.maxX - 8, y: window.midY)] {
      let card = RadiusNativePaneDragChrome.miniatureScreenFrame(pointer: point, size: size)
      XCTAssertEqual(card.size, size)
      XCTAssertEqual(card.midX, point.x)
      XCTAssertEqual(card.midY, point.y)
      XCTAssertFalse(window.contains(card))
      let padded = card.insetBy(dx: -RadiusNativePaneDragChrome.miniatureShadowPadding,
        dy: -RadiusNativePaneDragChrome.miniatureShadowPadding)
      XCTAssertTrue(padded.contains(card))
      XCTAssertEqual(padded.width, 274)
    }
  }
  func testDragHighlightUsesThemeHueForNativeAndReferencePaint() throws {
    let chrome = RadiusNativePaneDragChrome(frame: .init(x: 0, y: 0, width: 100, height: 100))
    chrome.frames = ["a": .init(x: 4, y: 4, width: 90, height: 90)]
    chrome.dropPaneID = "a"
    // Reuse the same chrome across theme changes, including both appearances.
    for dark in [false, true] {
      chrome.dark = dark
      for (hex, rgb): (String, UInt32) in [("#C254A5", 0xc254a5), ("#268D62", 0x268d62), ("#D98226", 0xd98226)] {
        chrome.accentColor = NSColor.radiusHex(hex, fallback: .controlAccentColor)
        XCTAssertEqual(RadiusNativePaneDragChrome.argb(chrome.accentColor), 0xff000000 | rgb)
        XCTAssertEqual(RadiusNativePaneDragChrome.argb(chrome.highlightColor), 0x29000000 | rgb)
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 100,
          pixelsHigh: 100, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
          isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
        let graphics = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
        NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = graphics
        chrome.draw(chrome.bounds); graphics.flushGraphics(); NSGraphicsContext.restoreGraphicsState()
        // Bitmap rows are top-down; this samples local y=80, below the header.
        let fill = try XCTUnwrap(bitmap.colorAt(x: 50, y: 20)?.usingColorSpace(.sRGB))
        let expected = try XCTUnwrap(chrome.accentColor.usingColorSpace(.sRGB))
        XCTAssertEqual(fill.alphaComponent, 0.16, accuracy: 0.01)
        XCTAssertEqual(fill.redComponent, expected.redComponent, accuracy: 0.03)
        XCTAssertEqual(fill.greenComponent, expected.greenComponent, accuracy: 0.03)
        XCTAssertEqual(fill.blueComponent, expected.blueComponent, accuracy: 0.03)
      }
    }
  }
  func testCompositorOwnedPanesDoNotPaintASecondAppKitRectangle() throws {
    let chrome = RadiusNativePaneDragChrome(frame: .init(x: 0, y: 0, width: 100, height: 100))
    chrome.compositorOwnsPanes = true
    chrome.frames = ["a": .init(x: 4, y: 4, width: 90, height: 90)]
    chrome.titles = ["a": "Home"]; chrome.dropPaneID = "a"
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 100,
      pixelsHigh: 100, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
      isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
    let graphics = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
    NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current = graphics
    chrome.draw(chrome.bounds); graphics.flushGraphics(); NSGraphicsContext.restoreGraphicsState()
    for y in 0..<100 { for x in 0..<100 {
      XCTAssertEqual(bitmap.colorAt(x: x, y: y)?.alphaComponent, 0)
    }}
    for scale: CGFloat in [1, 2] {
      let image = try headerImage(scale: scale)
      XCTAssertEqual(image.height, Int(36 * scale))
      XCTAssertLessThan(image.width, Int(120 * scale), "Capture the actual title handle, not page pixels or action buttons")
      if let directory = ProcessInfo.processInfo.environment["RADIUS_MOVE_ICON_EVIDENCE"] {
        try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
          .write(to: URL(fileURLWithPath: directory).appendingPathComponent("pane-title-\(Int(scale))x.png"))
      }
    }
  }
  func testDragGroundStaysBelowCompositorAndRestoresWithoutCloning() {
    for vibrant in [false, true] {
      let container = NSView(frame: .init(x: 0, y: 0, width: 800, height: 600))
      let material = NSVisualEffectView(frame: container.bounds)
      if vibrant { container.addSubview(material) }
      let renderer = NSView(frame: container.bounds), overlay = NSView(frame: container.bounds)
      container.addSubview(renderer); container.addSubview(overlay)
      let backdrop = RadiusNativeWindowBackdropView(frame: container.bounds)
      overlay.addSubview(backdrop)
      for _ in 0..<3 {
        RadiusNativePaneDragGround.place(backdrop, beneathCompositorIn: container)
        XCTAssertTrue(backdrop.superview === (vibrant ? material : container))
        if !vibrant { XCTAssertTrue(container.subviews.first === backdrop) }
        backdrop.update(path: RadiusNativeWindowBackdropGeometry.path(bounds: container.bounds, card: nil))
        XCTAssertTrue((backdrop.layer?.mask as? CAShapeLayer)?.path?.contains(.init(x: 400, y: 300)) == true)
        RadiusNativePaneDragGround.restore(backdrop, to: overlay)
        XCTAssertTrue(overlay.subviews.first === backdrop)
        XCTAssertTrue(renderer.superview === container)
      }
    }
  }

  func testDragHitRegionTracksVisibleTitleInsteadOfTheFullHeader() {
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 500, height: 40))
    header.onPaneDragPress = { _ in true }
    for title in ["Home", String(repeating: "Long title ", count: 30), "Home"] {
      header.update(tab: .init(tabId: 1, title: title), cellId: "a", dark: false,
        splitEnabled: true, closeEnabled: true)
      header.layoutSubtreeIfNeeded()
      let rect = header.titleDragRect
      XCTAssertTrue(rect.contains(CGPoint(x: header.favicon.frame.midX, y: header.favicon.frame.midY)))
      XCTAssertTrue(rect.contains(CGPoint(x: header.titleLabel.frame.minX + 5, y: header.bounds.midY)))
      XCTAssertFalse(rect.contains(CGPoint(x: 30, y: 1)), "Blank space above title is not draggable")
      XCTAssertFalse(rect.intersects(header.sidewaysButton.frame))
      if title == "Home" {
        XCTAssertLessThan(rect.maxX, 100)
        XCTAssertFalse(rect.contains(CGPoint(x: 200, y: header.bounds.midY)))
      } else {
        XCTAssertEqual(rect.maxX, header.titleLabel.frame.maxX + 8, accuracy: 0.001)
      }
    }
  }

  func testMoveIconKeepsArrowheadsSeparatedAtFaviconScale() throws {
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 300, height: 36))
    let image = try XCTUnwrap(header.moveIcon.image)
    XCTAssertEqual(image.size, CGSize(width: 16, height: 16))
    XCTAssertTrue(image.isTemplate)
    for scale in [1, 2] {
      let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
        pixelsWide: 16 * scale, pixelsHigh: 16 * scale, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
        bytesPerRow: 0, bitsPerPixel: 0))
      bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
      let graphics = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = graphics
      graphics.cgContext.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
      image.draw(in: .init(x: 0, y: 0, width: 16, height: 16))
      graphics.flushGraphics()
      NSGraphicsContext.restoreGraphicsState()
      for x in [5, 10] {
        for y in [5, 10] {
          let alpha = try XCTUnwrap(bitmap.colorAt(x: x * scale, y: y * scale)).alphaComponent
          XCTAssertLessThan(alpha, 0.05, "Arrowheads must not join into a diamond")
        }
      }
      XCTAssertGreaterThan(try XCTUnwrap(bitmap.colorAt(x: 8 * scale, y: 8 * scale)).alphaComponent, 0.5)
      if let directory = ProcessInfo.processInfo.environment["RADIUS_MOVE_ICON_EVIDENCE"] {
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
          .write(to: URL(fileURLWithPath: directory).appendingPathComponent("move-icon-\(scale)x.png"))
      }
    }
  }

  func testDragChromePaintLeavesRoundedCornersTransparentAtEveryPose() throws {
    let chrome = RadiusNativePaneDragChrome(frame: .init(x: 0, y: 0, width: 360, height: 300))
    chrome.headerInsets = ["a": 36]
    chrome.titles = ["a": "A moving pane"]
    for dark in [false, true] {
      for highlighted in [false, true] {
        for scale in [1, 2] {
          for frame in [CGRect(x: 16, y: 18, width: 300, height: 250),
                        CGRect(x: 67, y: 43, width: 180, height: 180)] {
            chrome.dark = dark
            chrome.dropPaneID = highlighted ? "a" : nil; chrome.frames = ["a": frame]
            let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
              pixelsWide: 360 * scale, pixelsHigh: 300 * scale, bitsPerSample: 8,
              samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
              bytesPerRow: 0, bitsPerPixel: 0))
            bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
            let graphics = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = graphics
            graphics.cgContext.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            graphics.cgContext.translateBy(x: 0, y: 300)
            graphics.cgContext.scaleBy(x: 1, y: -1)
            chrome.draw(chrome.bounds)
            graphics.flushGraphics()
            NSGraphicsContext.restoreGraphicsState()
            func alpha(_ x: CGFloat, _ y: CGFloat) throws -> CGFloat {
              try XCTUnwrap(bitmap.colorAt(x: Int(x * CGFloat(scale)), y: Int(y * CGFloat(scale)))).alphaComponent
            }
            for x in [frame.minX + 1, frame.maxX - 2] {
              for y in [frame.minY + 1, frame.maxY - 2] {
                XCTAssertLessThan(try alpha(x, y), 0.05,
                  "No square backing at \(x),\(y), dark=\(dark), highlighted=\(highlighted), scale=\(scale)")
              }
            }
            XCTAssertGreaterThan(try alpha(frame.midX, frame.minY + 4), 0.95,
              "Header remains opaque inside the rounded pane")
            if !highlighted {
              for x in [frame.minX, frame.maxX - 1] {
                XCTAssertEqual(try alpha(x, frame.midY), 0,
                  "Non-target and settling panes must not gain a drag-only border")
              }
            }
          }
        }
      }
    }
  }

  func testTwoPaneDropOutlineUsesWholeProjectedPaneForEveryZone() throws {
    let bounds = CGRect(x: 256, y: 8, width: 1000, height: 800)
    for axis in [PaneAxis.horizontal, .vertical] {
      let snapshot = try PaneSnapshot(layoutID: "s", revision: 1,
        root: .split(id: "r", axis: axis, children: [.pane("a"), .pane("b")], weights: [1, 1]),
        focusedPaneID: "b")
      for source in ["a", "b"] {
        for zone in PaneDropZone.allCases {
          let intent = PaneMoveIntent(layoutID: "s", expectedRevision: 1,
            sourceID: source, targetID: source == "a" ? "b" : "a", zone: zone)
          let preview = try PanePreview.project(intent, in: snapshot)
          let frames = try RadiusNativePaneDragPresenter.previewFrames(preview, in: bounds)
          let plan = RadiusNativePaneDragChromePlan(frames: frames, dropPaneID: source)
          XCTAssertEqual(plan.panes.count, 2, "No extra target-box outline")
          let drop = try XCTUnwrap(plan.panes.first(where: \.isDropTarget))
          XCTAssertEqual(plan.panes.filter(\.accented).count, 1)
          XCTAssertEqual(drop.id, source)
          XCTAssertEqual(drop.frame, frames[source])
          let horizontal = zone == .center ? axis == .horizontal : zone == .left || zone == .right
          let leadingClearance: CGFloat = drop.frame.minX == bounds.minX ? 0 : 3
          let rawWidth = horizontal ? (bounds.width - 8) / 2 : bounds.width
          XCTAssertEqual(drop.frame.width, rawWidth - leadingClearance - 3, accuracy: 0.001)
          XCTAssertEqual(drop.frame.height, horizontal ? bounds.height : (bounds.height - 8) / 2 - 3, accuracy: 0.001)
        }
      }
    }
  }

  func testDropAccentFollowsAnimatedSourceFrameWithoutSecondFocusOutline() throws {
    let from: [String: CGRect] = ["a": .init(x: 0, y: 0, width: 300, height: 500),
      "b": .init(x: 308, y: 0, width: 300, height: 500), "c": .init(x: 616, y: 0, width: 300, height: 500)]
    var to = from; to["a"] = from["c"]; to["c"] = from["a"]
    var motion = PaneMotion()
    motion.retarget(to: from, at: 0, reducedMotion: true)
    motion.retarget(to: to, at: 1)
    for time in [1.0, 1.02, 1.04, 1.08] {
      let frames = motion.sample(at: time).mapValues(\.frame)
      let plan = RadiusNativePaneDragChromePlan(frames: frames, dropPaneID: "a")
      XCTAssertEqual(plan.panes.count, frames.count)
      XCTAssertEqual(plan.panes.filter(\.accented).map(\.id), ["a"])
      XCTAssertEqual(plan.panes.first(where: \.isDropTarget)?.frame, frames["a"])
    }
    let cancelled = RadiusNativePaneDragChromePlan(frames: from, dropPaneID: nil)
    XCTAssertFalse(cancelled.panes.contains(where: \.isDropTarget))
    XCTAssertTrue(cancelled.panes.filter(\.accented).isEmpty)
    let closed = RadiusNativePaneDragChromePlan(frames: from, dropPaneID: "closed")
    XCTAssertFalse(closed.panes.contains(where: \.isDropTarget))
    XCTAssertTrue(closed.panes.filter(\.accented).isEmpty)
  }

  func testTitleHoverReplacesFaviconWithoutChangingGeometryOrActionTargets() throws {
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 500, height: 60),
      styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false; defer { window.close() }
    let header = RadiusNativeSplitTitleHeader(frame: .init(x: 0, y: 0, width: 500, height: 40))
    window.contentView!.addSubview(header)
    header.update(tab: .init(tabId: 1, title: "Pane title"), cellId: "pane", dark: false,
      splitEnabled: true, closeEnabled: true)
    var presses = 0, focuses = 0, windowDrags = 0
    header.onPaneDragPress = { _ in presses += 1; return true }
    header.onFocus = { focuses += 1 }
    header.onBackgroundMouseDown = { _, _ in windowDrags += 1; return true }
    header.layoutSubtreeIfNeeded()
    header.setTitleHovered(false, animated: false)
    let image = header.favicon.image
    let frames = header.subviews.map(\.frame)
    XCTAssertFalse(header.favicon.isHidden)
    XCTAssertEqual(header.favicon.layer?.opacity, 1)
    XCTAssertEqual(header.moveIcon.layer?.opacity, 0)
    header.setTitleHovered(true)
    XCTAssertEqual(header.favicon.layer?.opacity, 0)
    XCTAssertEqual(header.moveIcon.layer?.opacity, 1)
    if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
      XCTAssertEqual(header.moveIcon.layer?.animation(forKey: "pane-title-hover")?.duration,
        RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
    }
    XCTAssertEqual(header.subviews.map(\.frame), frames)
    XCTAssertTrue(header.favicon.image === image)
    XCTAssertFalse(header.titleDragRect.intersects(header.sidewaysButton.frame))
    let titlePoint = CGPoint(x: header.titleLabel.frame.minX + 15, y: header.bounds.midY)
    let event = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
      location: header.convert(titlePoint, to: nil), modifierFlags: [], timestamp: 0,
      windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
    XCTAssertTrue(header.hitTest(header.convert(titlePoint, to: header.superview)) === header)
    header.mouseDown(with: event)
    XCTAssertEqual(presses, 1); XCTAssertEqual(focuses, 0); XCTAssertEqual(windowDrags, 0)
    let blank = CGPoint(x: header.titleDragRect.maxX + 20, y: header.bounds.midY)
    XCTAssertLessThan(blank.x, header.sidewaysButton.frame.minX)
    let blankEvent = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown,
      location: header.convert(blank, to: nil), modifierFlags: [], timestamp: 0,
      windowNumber: window.windowNumber, context: nil, eventNumber: 2, clickCount: 1, pressure: 1))
    header.mouseDown(with: blankEvent)
    XCTAssertEqual(presses, 1, "Empty title-lane space must not begin a pane drag")
    XCTAssertEqual(focuses, 1); XCTAssertEqual(windowDrags, 1)
    focuses = 0; windowDrags = 0
    // A busy native presenter must never turn title dragging into window dragging.
    header.onPaneDragPress = { _ in false }
    header.mouseDown(with: event)
    XCTAssertEqual(focuses, 1); XCTAssertEqual(windowDrags, 0)
    header.setTitleHovered(false, animated: false)
    XCTAssertEqual(header.favicon.layer?.opacity, 1)
    XCTAssertNil(header.moveIcon.layer?.animation(forKey: "pane-title-hover"))
    header.setTitleHovered(true, animated: false)
    header.onPaneDragPress = nil
    XCTAssertFalse(header.titleHovered)
    XCTAssertEqual(header.moveIcon.layer?.opacity, 0)
    XCTAssertEqual(header.favicon.layer?.opacity, 1)
    header.setTitleHovered(true)
    XCTAssertFalse(header.titleHovered, "Non-draggable/single-pane titles keep their favicon")
    XCTAssertTrue(header.favicon.image === image)
  }

  func testPreviewUsesCommittedNativeGeometryIncludingNestedInsets() throws {
    let root: RadiusNativeTabSlotNode = .split(id: "r", axis: .horizontal, children: [
      .leaf(id: "a", tabId: 1),
      .split(id: "v", axis: .vertical, children: [.leaf(id: "b", tabId: 2), .leaf(id: "c", tabId: 3)], sizes: [2, 3])
    ], sizes: [1, 2])
    let slot = RadiusNativeTabSlot(id: "slot", root: root)
    let layout = RadiusNativeTabLayout(slots: [slot], activeSlotId: slot.id, focusedCellId: "a")
    let bounds = CGRect(x: 256, y: 8, width: 1200, height: 850)
    let native = RadiusNativeSplitPaneGeometryEngine.layout(browserCardFrame: bounds, splitLayout: layout, activeTabId: 1)
    let projection = try RadiusNativePaneKitAdapter.project(slot: slot, revision: 1, focusedCellID: "a")
    let preview = try RadiusNativePaneDragPresenter.previewFrames(projection.snapshot, in: bounds)
    for pane in native {
      let frame = try XCTUnwrap(preview[pane.cellId])
      XCTAssertEqual(frame.minX, pane.frame.minX, accuracy: 0.001)
      XCTAssertEqual(frame.minY, pane.frame.minY, accuracy: 0.001)
      XCTAssertEqual(frame.width, pane.frame.width, accuracy: 0.001)
      XCTAssertEqual(frame.height, pane.frame.height, accuracy: 0.001)
    }
  }
  func testGripDefersFocusAndWindowDraggingUntilClickResolution() throws {
    let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 500, height: 60),
      styleMask: .borderless, backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false; defer { window.close() }
    let header = RadiusNativeSplitTitleHeader(frame: CGRect(x: 0, y: 0, width: 500, height: 40))
    window.contentView!.addSubview(header)
    var focus = 0, grip = 0
    header.onFocus = { focus += 1 }
    header.onPaneDragPress = { _ in grip += 1; return true }
    let point = header.convert(CGPoint(x: 10, y: 20), to: nil)
    let event = try XCTUnwrap(NSEvent.mouseEvent(with: .leftMouseDown, location: point,
      modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
    header.mouseDown(with: event)
    XCTAssertEqual(grip, 1); XCTAssertEqual(focus, 0)
    header.onPaneDragPress = nil
    header.mouseDown(with: event)
    XCTAssertEqual(focus, 1)
  }
  func testInsufficientPreviewSpaceRejectsBeforeBrowserCommit() throws {
    let snapshot = try PaneSnapshot(layoutID: "s", revision: 1,
      root: .split(id: "r", axis: .horizontal, children: [.pane("a"), .pane("b"), .pane("c")], weights: [1, 1, 1]))
    XCTAssertThrowsError(try RadiusNativePaneDragPresenter.previewFrames(snapshot, in: CGRect(x: 0, y: 0, width: 100, height: 100)))
  }
}

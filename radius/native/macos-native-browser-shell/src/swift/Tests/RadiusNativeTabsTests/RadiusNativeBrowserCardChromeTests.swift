import CoreGraphics
import AppKit
import ImageIO
import Foundation
import XCTest
@testable import RadiusNativeTabs

/// Geometry/path/theme/receipt-gate and owned-memory paint checks. The native
/// layer test uses a detached view; no window or browser profile is created.
final class RadiusNativeBrowserCardChromeTests: XCTestCase {
  private let accent = RadiusNativeRGBA.rgb255(67, 101, 245)
  private func geometry(_ single: RadiusNativeSinglePaneLayout, width: CGFloat = 900,
    sidebar: CGFloat = 248, collapsed: Bool = false, fullscreen: Bool = false) -> RadiusNativeBrowserGeometryLayout {
    RadiusNativeBrowserGeometryEngine.layout(windowContentBounds: CGRect(x: 0, y: 0, width: width, height: 600),
      sidebarWidth: sidebar, sidebarMinimumWidth: 180, sidebarMaximumWidth: 360,
      sidebarCollapsed: collapsed, contentFullscreen: fullscreen, input: single)
  }
  private func single(bookmarks: Bool = false, dark: Bool = false, privateMode: Bool = false,
     hidden: Bool = false, collapsed: Bool = false, width: CGFloat = 900) -> RadiusNativeBrowserCardChromePlan? {
    let input = RadiusNativeSinglePaneLayout(enabled: true, targetWebContentsId: 11,
      bookmarksVisible: bookmarks, siteActionPrivateBrowsing: privateMode)
    return .make(geometry: geometry(input, width: width, collapsed: collapsed),
      single: input, activeTabID: 11, panes: [], contexts: [], splitViewports: [], dark: dark,
      accent: accent,  hidden: hidden)
  }
  private func splitInput(axis: RadiusNativeSplitAxis = .horizontal) -> (RadiusNativeBrowserGeometryLayout, [RadiusNativeSplitPaneGeometry],
    [RadiusNativeFocusedSplitPaneToolbarContext], [RadiusNativeBrowserSplitViewportGeometry]) {
    let geometry = geometry(.init())
    let panes = RadiusNativeSplitPaneGeometryEngine.layout(browserCardFrame: geometry.browserCardFrame,
      splitLayout: .init(slots: [.init(id: "slot", root: .split(id: "root", axis: axis,
        children: [.leaf(id: "left", tabId: 11), .leaf(id: "right", tabId: 12)], sizes: [0.45, 0.55]))],
        activeSlotId: "slot", focusedCellId: "right"), activeTabId: 12)
    let contexts = RadiusNativeFocusedSplitPaneToolbarResolver.resolveAll(presentations: [
      .init(cellId: "left", tabId: 11, addressBarPresentation: .init(tabId: 11)),
      .init(cellId: "right", tabId: 12, bookmarksVisible: true,
        addressBarPresentation: .init(tabId: 12), siteActionPrivateBrowsing: true)
    ], panes: panes, contentFullscreen: false)
    return (geometry, panes, contexts, RadiusNativeSplitViewportGeometryEngine.layout(
      panes: panes, toolbarContexts: contexts, contentFullscreen: false))
  }
  private func split(_ input: (RadiusNativeBrowserGeometryLayout, [RadiusNativeSplitPaneGeometry],
    [RadiusNativeFocusedSplitPaneToolbarContext], [RadiusNativeBrowserSplitViewportGeometry]),
    active: Int? = 12, dark: Bool = true) -> RadiusNativeBrowserCardChromePlan? {
    .make(geometry: input.0, single: .init(), activeTabID: active, panes: input.1,
      contexts: input.2, splitViewports: input.3, dark: dark, accent: accent,
       hidden: false)
  }

  func testLightAndDarkHeadersCompositeOverCorrectPaneGround() {
    let light = RadiusNativeBrowserCardTheme(dark: false, privateBrowsing: false)
    let dark = RadiusNativeBrowserCardTheme(dark: true, privateBrowsing: false)
    XCTAssertEqual(light.pane, .rgb255(252, 252, 251)); XCTAssertEqual(light.urlTheme.chrome, light.pane)
    XCTAssertEqual(dark.pane, .rgb255(15, 15, 15))
    XCTAssertEqual(dark.urlTheme.chrome, .rgb255(16, 16, 22, alpha: 0.48))
  }

  @MainActor func testDragShadowsReuseRestingStylesAndExcludeMovingPages() throws {
    for dark in [false, true] {
      let plan = try XCTUnwrap(split(splitInput(), dark: dark))
      let root = NSView(frame: plan.bounds)
      let styles = Dictionary(uniqueKeysWithValues: plan.cards.map { ($0.key, $0) })
      let preview = RadiusNativePaneDragShadows(styles: styles, outer: plan.frame, bounds: plan.bounds)
      var frames = Dictionary(uniqueKeysWithValues: plan.cards.map { ($0.key, $0.frame) })
      preview.present(frames, in: root)
      XCTAssertNil(preview.hitTest(.init(x: 400, y: 200)))
      let groups = try XCTUnwrap(preview.layer?.sublayers)
      XCTAssertEqual(groups.count, plan.cards.filter { !$0.shadows.isEmpty }.count)
      let source = try XCTUnwrap(plan.cards.first)
      let path = RadiusNativeBrowserCardPath.rounded(source.frame, radius: source.shadowRadius)
      let group = try XCTUnwrap(groups.first { $0.sublayers?.first?.shadowPath == path })
      let shadows = try XCTUnwrap(group.sublayers)
      XCTAssertEqual(shadows.count, source.shadows.count)
      for (layer, style) in zip(shadows, source.shadows) {
        XCTAssertEqual(layer.shadowOpacity, Float(style.color.alpha))
        XCTAssertEqual(layer.shadowRadius, style.blur / 2)
        XCTAssertEqual(layer.shadowOffset, CGSize(width: style.offsetX, height: style.offsetY))
        XCTAssertEqual(layer.shadowPath, RadiusNativeBrowserCardPath.rounded(source.frame, radius: source.shadowRadius))
      }
      let mask = try XCTUnwrap(preview.layer?.mask as? CAShapeLayer)
      for frame in frames.values { XCTAssertFalse(mask.path!.contains(.init(x: frame.midX, y: frame.midY))) }
      // Overlap during reflow cannot create an even-odd hole that darkens content.
      frames = Dictionary(uniqueKeysWithValues: plan.cards.map { ($0.key, source.frame) })
      preview.present(frames, in: root)
      XCTAssertFalse(mask.path!.contains(.init(x: source.frame.midX, y: source.frame.midY)))
      XCTAssertTrue(preview.layer?.sublayers?.contains(group) == true, "Reuse shadow layers while tracking")
      preview.present([:], in: root)
      XCTAssertTrue(group.isHidden, "Extracted/parked cards leave no stale shadow")
      preview.removeFromSuperview()
    }
  }

  @MainActor
  func testPerPaneColorOnlyChangesHeaderPaintAndSurvivesGeometryUpdates() throws {
    let plan = try XCTUnwrap(split(splitInput()))
    let view = RadiusNativeBrowserCardChromeView(frame: plan.bounds)
    view.update(plan)
    let key = plan.cards[0].key, other = plan.cards[1].key
    let otherColor = view.debugHeaderColor(key: other)
    let mask = view.layer?.mask
    let sublayers = view.layer?.sublayers
    let red = RadiusNativePaneHeaderAppearance(argb: 0xffef3030)
    view.setHeaderAppearance(red, key: key, animated: false)
    XCTAssertEqual(view.debugHeaderColor(key: key), red.background.cgColor)
    XCTAssertEqual(view.debugHeaderColor(key: other), otherColor)
    XCTAssertTrue(view.layer?.mask === mask)
    XCTAssertEqual(view.layer?.sublayers, sublayers)
    view.update(plan, force: true)
    XCTAssertEqual(view.debugHeaderColor(key: key), red.background.cgColor)
    view.retainHeaderAppearances(keys: [])
    XCTAssertEqual(view.debugHeaderColor(key: key), plan.cards[0].headerFill.chromeCGColor)
  }

  func testPrivateColorsComeFromExplicitPaneInput() {
    let light = RadiusNativeBrowserCardTheme(dark: false, privateBrowsing: true)
    let dark = RadiusNativeBrowserCardTheme(dark: true, privateBrowsing: true)
    XCTAssertEqual(light.pane, .rgb255(17, 16, 25)); XCTAssertEqual(dark.pane, .rgb255(12, 11, 18))
    XCTAssertEqual(light.urlTheme.chrome, .rgb255(20, 19, 28, alpha: 0.5))
    XCTAssertEqual(dark.urlTheme.chrome, .rgb255(17, 16, 25, alpha: 0.54))
    XCTAssertEqual(dark.topEdge, .rgb255(213, 204, 255, alpha: 0.16*0.58))
    XCTAssertEqual(dark.bottomEdge, .rgb255(213, 204, 255, alpha: 0.08*0.82))
  }

  func testDarkInsetEdgesUseIndependentProductionGlassAlphas() {
    let dark = RadiusNativeBrowserCardTheme(dark: true, privateBrowsing: false)
    XCTAssertEqual(dark.topEdge.alpha, 0.0928, accuracy: 1e-12)
    XCTAssertEqual(dark.bottomEdge.alpha, 0.0697, accuracy: 1e-12)
    XCTAssertEqual(RadiusNativeBrowserCardTheme(dark: false, privateBrowsing: false).topEdge.alpha, 0)
    XCTAssertEqual(RadiusNativeBrowserCardTheme(dark: false, privateBrowsing: true).bottomEdge.alpha, 0)
  }

  func testLayeredShadowContractsPreserveOffsetsBlurAndAlpha() {
    let light = RadiusNativeBrowserCardTheme(dark: false, privateBrowsing: false)
    let dark = RadiusNativeBrowserCardTheme(dark: true, privateBrowsing: false)
    XCTAssertEqual(light.outerShadows.map(\.blur), [2, 16])
    XCTAssertEqual(light.outerShadows.map(\.offsetY), [1, 5])
    XCTAssertEqual(light.outerShadows.map { $0.color.alpha }, [0.07, 0.08])
    XCTAssertEqual(dark.outerShadows.map(\.blur), [3, 16])
    XCTAssertEqual(dark.outerShadows.map { $0.color.alpha }, [0.28, 0.24])
  }

  func testSingleCardUsesNativeFrameAndThirtyEightPointHeader() throws {
    let plan = try XCTUnwrap(single()), card = try XCTUnwrap(plan.cards.first)
    XCTAssertEqual(plan.cards.count, 1); XCTAssertEqual(card.frame, CGRect(x: 254, y: 6, width: 640, height: 588))
    XCTAssertEqual(card.header, CGRect(x: 254, y: 6, width: 640, height: 38))
    XCTAssertNil(card.separator, "The toolbar ground continues to the viewport without a dark rule")
    XCTAssertEqual(card.radius, 10); XCTAssertEqual(card.shadowRadius, 8); XCTAssertEqual(card.borderWidth, 0)
    XCTAssertNil(plan.focusRing)
    XCTAssertFalse(plan.paintRegions.contains { $0.contains(CGPoint(x: 500, y: 200)) })
    XCTAssertTrue(plan.paintRegions.contains { $0.contains(CGPoint(x: 500, y: 20)) })
    XCTAssertTrue(plan.paintRegions.allSatisfy { $0.minX >= 248 })
    XCTAssertFalse(plan.paintRegions.contains { $0.contains(CGPoint(x: 247, y: 20)) }, "Card shadows must not paint over the sidebar")
  }

  @MainActor
  func testEmptyWindowUsesNormalOuterShadowWithoutPaintingOverTheCanvas() throws {
    for dark in [false, true] {
      let state = RadiusNativeBrowserShellState(shellId: "empty-shadow", dark: dark)
      let layout = geometry(state.singlePaneLayout)
      let plan = try XCTUnwrap(RadiusNativeBrowserCardChromePlan.makeEmptyWindow(
        state: state, geometry: layout, hidden: false))
      let card = try XCTUnwrap(plan.cards.first)
      XCTAssertEqual(card.shadows, try XCTUnwrap(single(dark: dark)?.cards.first).shadows)
      XCTAssertEqual(card.shadowRadius, 8)
      XCTAssertFalse(plan.paintPath.contains(.init(x: card.frame.midX, y: card.frame.midY)))
      XCTAssertTrue(plan.paintPath.contains(.init(x: card.frame.minX - 2, y: card.frame.midY)))
      XCTAssertFalse(plan.paintPath.contains(.init(x: 247, y: card.frame.midY)))
      XCTAssertNil(RadiusNativeBrowserCardChromePlan.makeEmptyWindow(state: state, geometry: layout, hidden: true))
      let loading = RadiusNativeBrowserShellState(shellId: "empty-shadow",
        tabs: [.init(tabId: 1, title: "Loading", url: "https://example.test", loading: true)])
      XCTAssertNil(RadiusNativeBrowserCardChromePlan.makeEmptyWindow(state: loading, geometry: layout, hidden: false))
      let view = RadiusNativeBrowserCardChromeView(frame: plan.bounds)
      view.update(plan)
      let layer = try XCTUnwrap(view.layer)
      // CALayer.render(in:) omits compositor shadows. Verify the configured
      // shadow layers against a regular pane, including their unclipped paths.
      func shadowLayers(_ root: CALayer) -> [CALayer] {
        (root.shadowOpacity > 0 ? [root] : []) + (root.sublayers ?? []).flatMap(shadowLayers)
      }
      let normal = RadiusNativeBrowserCardChromeView(frame: plan.bounds)
      normal.update(try XCTUnwrap(single(dark: dark)))
      let actual = shadowLayers(layer)
      let expected = shadowLayers(try XCTUnwrap(normal.layer))
      XCTAssertEqual(actual.count, 2)
      XCTAssertEqual(actual.map(\.shadowOpacity), expected.map(\.shadowOpacity))
      XCTAssertEqual(actual.map(\.shadowOffset), expected.map(\.shadowOffset))
      XCTAssertEqual(actual.map(\.shadowRadius), expected.map(\.shadowRadius))
      XCTAssertEqual(actual.map(\.shadowPath), expected.map(\.shadowPath))
      XCTAssertTrue(actual.allSatisfy { !$0.masksToBounds && $0.mask == nil })

    }
  }

  func testBookmarksRemoveTopbarSeparatorButKeepFullChromeStack() throws {
    let plan = try XCTUnwrap(single(bookmarks: true)), card = try XCTUnwrap(plan.cards.first)
    XCTAssertEqual(card.header?.height, 37); XCTAssertNil(card.separator)
    XCTAssertEqual(plan.protectedContent.first?.minY, 79)
    XCTAssertTrue(plan.paintRegions.contains { $0.contains(CGPoint(x: 500, y: 60)) })
    XCTAssertFalse(plan.paintRegions.contains { $0.contains(CGPoint(x: 500, y: 100)) })
  }



  func testSidebarCollapseAndResizeRebuildOnlyCurrentGeometry() throws {
    let expanded = try XCTUnwrap(single()), collapsed = try XCTUnwrap(single(collapsed: true)), resized = try XCTUnwrap(single(width: 700))
    XCTAssertEqual(collapsed.frame.minX, 6); XCTAssertEqual(collapsed.frame.width, 888)
    XCTAssertEqual(resized.frame.maxX, 694); XCTAssertNotEqual(expanded, resized)
    XCTAssertEqual(expanded, try XCTUnwrap(single()), "Identical layout is an equality-stable no-op")
  }

  func testHiddenFullscreenAndUnownedSingleGeometryProduceNoPaint() {
    XCTAssertNil(single(hidden: true))
    let input = RadiusNativeSinglePaneLayout(enabled: true, targetWebContentsId: 11)
    XCTAssertNil(RadiusNativeBrowserCardChromePlan.make(geometry: geometry(input, fullscreen: true),
      single: input, activeTabID: 11, panes: [], contexts: [], splitViewports: [], dark: false,
      accent: accent,  hidden: false))
    XCTAssertNil(RadiusNativeBrowserCardChromePlan.make(geometry: geometry(input), single: input,
      activeTabID: 12, panes: [], contexts: [], splitViewports: [], dark: false,
      accent: accent,  hidden: false))
  }

  func testSplitCardsUsePerPaneThemeBorderAndBookmarkHeights() throws {
    let input = splitInput(), plan = try XCTUnwrap(split(input))
    XCTAssertEqual(plan.cards.count, 2)
    XCTAssertEqual(plan.cards[0].frame, input.1[0].frame); XCTAssertEqual(plan.cards[1].frame, input.1[1].frame)
    XCTAssertEqual(plan.cards[0].radius, 10); XCTAssertEqual(plan.cards[1].radius, 10)
    XCTAssertEqual(plan.cards[0].border.alpha, 0.044, accuracy: 1e-12)
    XCTAssertEqual(plan.cards[1].border, .clear)
    XCTAssertEqual(plan.cards[0].header?.height, 38); XCTAssertEqual(plan.cards[1].header?.height, 37)
    XCTAssertEqual(plan.cards[1].headerFill, .rgb255(17, 16, 25, alpha: 0.54))
  }

  func testSplitsHaveOnlyIndependentOpaqueCardsInBothAxesAndAppearances() throws {
    for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
      for dark in [false, true] {
        let input = splitInput(axis: axis), plan = try XCTUnwrap(split(input, dark: dark))
        let singleCard = try XCTUnwrap(single(dark: dark)?.cards.first)
        for card in plan.cards {
          XCTAssertEqual(card.shadows, singleCard.shadows)
          XCTAssertEqual(card.shadowRadius, singleCard.shadowRadius)
        }
        XCTAssertEqual(plan.cards.map(\.frame), input.1.map(\.frame))
        XCTAssertFalse(plan.cards.contains { $0.key == "split-frame" })
        XCTAssertTrue(plan.cards.allSatisfy { $0.fill.alpha == 1 })
        XCTAssertEqual(plan.cards[0].fill, RadiusNativeBrowserCardTheme(dark: dark, privateBrowsing: false).pane)
        XCTAssertEqual(plan.cards[1].fill, RadiusNativeBrowserCardTheme(dark: dark, privateBrowsing: true).pane)
      }
    }
  }

  @MainActor func testSplitShadowsPaintBehindEveryCardWithoutClippingAtItsEdge() throws {
    let plan = try XCTUnwrap(split(splitInput()))
    let view = RadiusNativeBrowserCardChromeView(frame: plan.bounds, lowGraphics: false)
    view.update(plan)
    let layers = try XCTUnwrap(view.layer?.sublayers)
    let shadowGroups = layers.filter { $0.sublayers?.first?.shadowPath != nil }
    XCTAssertEqual(shadowGroups.count, plan.cards.count)
    let frontLayers = layers.filter { !shadowGroups.contains($0) }
    for group in shadowGroups {
      XCTAssertNil(group.mask)
      XCTAssertTrue(frontLayers.allSatisfy { $0.zPosition > group.zPosition })
    }
    view.update(try XCTUnwrap(single()))
    XCTAssertTrue(shadowGroups.allSatisfy { $0.superlayer == nil })
  }

  func testFocusRingUsesOnlyAuthoritativeActivePane() throws {
    let input = splitInput(), plan = try XCTUnwrap(split(input)), ring = try XCTUnwrap(plan.focusRing)
    XCTAssertEqual(ring.frame, input.1[1].frame); XCTAssertEqual(ring.accent, accent.withAlpha(0.54))
    XCTAssertNil(split(input, active: 11))
  }

  func testRoundedViewportCutoutDoesNotClipTheFocusRingCorners() throws {
    for axis in [RadiusNativeSplitAxis.horizontal, .vertical] {
      let plan = try XCTUnwrap(split(splitInput(axis: axis)))
      let ring = try XCTUnwrap(plan.focusRing)
      let paintPath = plan.paintPath
      var clippedPoints = 0
      for x in stride(from: ring.frame.minX - 3, through: ring.frame.maxX + 3, by: 0.5) {
        for y in stride(from: ring.frame.maxY - 14, through: ring.frame.maxY + 3, by: 0.5) {
          let point = CGPoint(x: x, y: y)
          if ring.path.contains(point, using: .evenOdd) && !paintPath.contains(point) {
            clippedPoints += 1
          }
        }
      }
      XCTAssertEqual(clippedPoints, 0, "The native page's transparent rounded corners must not cut away focus-ring ink")
    }
  }

  func testRoundedPaintMaskStillExcludesEveryHostedGuestShape() throws {
    let plans = try [XCTUnwrap(single()), XCTUnwrap(single(bookmarks: true)),
      XCTUnwrap(split(splitInput())), XCTUnwrap(split(splitInput(axis: .vertical)))]
    for plan in plans {
      let paintPath = plan.paintPath
      for clip in plan.contentClips {
        let guestPath = clip.path(in: clip.hostedFrame)
        var overlappingPoints = 0
        for x in stride(from: clip.hostedFrame.minX + 0.125, through: clip.hostedFrame.maxX, by: 0.5) {
          for y in stride(from: clip.hostedFrame.minY + 0.125, through: clip.hostedFrame.maxY, by: 0.5) {
            let point = CGPoint(x: x, y: y)
            if guestPath.contains(point) && paintPath.contains(point) { overlappingPoints += 1 }
          }
        }
        XCTAssertEqual(overlappingPoints, 0, "Exact guest and paint paths must remain disjoint")
        // Quartz can share boundary-pixel coverage between a shape and its
        // inverse. No chrome may reach a fully interior guest pixel at 1x/2x.
        for scale in [1, 2] {
          let width = Int(plan.bounds.width) * scale, height = Int(plan.bounds.height) * scale
          var pixels = [UInt8](repeating: 0, count: width * height)
          try pixels.withUnsafeMutableBytes { data in
            let context = try XCTUnwrap(CGContext(data: data.baseAddress, width: width, height: height,
              bitsPerComponent: 8, bytesPerRow: width, space: CGColorSpaceCreateDeviceGray(),
              bitmapInfo: CGImageAlphaInfo.none.rawValue))
            context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
            context.setAllowsAntialiasing(false)
            context.setFillColor(CGColor(gray: 1, alpha: 1))
            context.addPath(clip.path(in: clip.hostedFrame.insetBy(dx: 1 / CGFloat(scale), dy: 1 / CGFloat(scale))))
            context.clip()
            context.addPath(paintPath); context.fillPath()
          }
          XCTAssertEqual(pixels.max(), 0, "\(scale)x chrome must not paint opaque native guest pixels")
        }
      }
      XCTAssertFalse(paintPath.contains(CGPoint(x: plan.frame.minX - 7, y: plan.frame.midY)),
        "Card ink must remain outside the sidebar")
    }
  }

  func testViewportClipPreservesSquareToolbarSeamAndRoundedBottomCorners() {
    let clip = RadiusNativeBrowserCardContentClip(frame: CGRect(x: 10.6, y: 8.4, width: 99.8, height: 48.2),
      corners: RadiusNativePageCorners.viewport(fullscreen: false, split: true, hasToolbar: true))
    XCTAssertEqual(clip.hostedFrame, CGRect(x: 11, y: 8, width: 99, height: 49))
    for rect in [clip.frame, clip.hostedFrame] {
      let path = clip.path(in: rect)
      XCTAssertTrue(path.contains(CGPoint(x: rect.minX + 0.25, y: rect.minY + 0.25)))
      XCTAssertFalse(path.contains(CGPoint(x: rect.minX + 0.25, y: rect.maxY - 0.25)))
      XCTAssertFalse(path.contains(CGPoint(x: rect.maxX - 0.25, y: rect.maxY - 0.25)))
      XCTAssertTrue(path.contains(CGPoint(x: rect.midX, y: rect.maxY - 0.25)))
    }
  }

  @MainActor
  func testNativeChromeLayerUsesRoundedViewportMask() throws {
    let plan = try XCTUnwrap(split(splitInput(), dark: false))
    let view = RadiusNativeBrowserCardChromeView(frame: plan.bounds)
    view.update(plan)
    let layer = try XCTUnwrap(view.layer)
    let mask = try XCTUnwrap(layer.mask as? CAShapeLayer)
    let path = try XCTUnwrap(mask.path)
    XCTAssertEqual(path, plan.paintPath)
    guard let directory = ProcessInfo.processInfo.environment["RADIUS_PREVIEW_EVIDENCE_DIR"] else { return }
    try FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
    for before in [true, false] {
      if before {
        let rectangular = CGMutablePath(); rectangular.addRects(plan.paintRegions)
        mask.path = rectangular
      } else { view.update(plan, force: true) }
      let context = try XCTUnwrap(CGContext(data: nil, width: Int(plan.bounds.width) * 2,
        height: Int(plan.bounds.height) * 2, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.scaleBy(x: 2, y: 2)
      context.translateBy(x: 0, y: plan.bounds.height); context.scaleBy(x: 1, y: -1)
      context.setFillColor(CGColor(gray: 0.9, alpha: 1)); context.fill(plan.bounds)
      context.setFillColor(CGColor(gray: 1, alpha: 1))
      for clip in plan.contentClips { context.addPath(clip.path(in: clip.hostedFrame)); context.fillPath() }
      layer.render(in: context)
      let image = try XCTUnwrap(context.makeImage())
      let url = URL(fileURLWithPath: directory).appendingPathComponent(before ? "corners-before.png" : "corners-after.png")
      let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil))
      CGImageDestinationAddImage(destination, image, nil)
      XCTAssertTrue(CGImageDestinationFinalize(destination))
    }
  }

  func testPartialAndDuplicateSplitContextsFailClosed() {
    let input = splitInput()
    XCTAssertNil(split((input.0, input.1, Array(input.2.prefix(1)), input.3)))
    XCTAssertNil(split((input.0, input.1, [input.2[0],input.2[0]], input.3)))
    XCTAssertNil(split((input.0, input.1, input.2, Array(input.3.prefix(1)))))
  }

  func testForeignOrDuplicateViewportIdentityCannotAuthorizePaint() {
    let input = splitInput(), wrong = RadiusNativeBrowserSplitViewportGeometry(cellId: "left", tabId: 11,
      targetWebContentsId: 999, viewportRect: input.3[0].viewportRect.cgRect)
    XCTAssertNil(split((input.0, input.1, input.2, [wrong,input.3[1]])))
    XCTAssertNil(split((input.0, input.1, input.2, [input.3[0],input.3[0]])))
  }

  func testOverlappingOrOutOfBoundsGuestShapesCannotAuthorizePaint() {
    let input = splitInput()
    let overlap = RadiusNativeBrowserSplitViewportGeometry(cellId: "right", tabId: 12,
      targetWebContentsId: 12, viewportRect: input.3[0].viewportRect.cgRect)
    XCTAssertNil(split((input.0, input.1, input.2, [input.3[0], overlap])))
    let outside = RadiusNativeBrowserSplitViewportGeometry(cellId: "right", tabId: 12,
      targetWebContentsId: 12, viewportRect: CGRect(x: -100, y: -100, width: 100, height: 100))
    XCTAssertNil(split((input.0, input.1, input.2, [input.3[0], outside])))
  }

  func testProtectedRectContainsFractionalAndIntegerDIPHostedEdges() {
    let raw = CGRect(x: 10.6, y: 8.4, width: 99.8, height: 48.2)
    let protected = RadiusNativeBrowserCardChromePlan.protectedRect(raw)
    XCTAssertTrue(protected.contains(raw))
    XCTAssertEqual(protected, CGRect(x: 10.6, y: 8, width: 99.8, height: 49))
    XCTAssertEqual(RadiusNativeBrowserCardChromePlan.protectedRect(.zero), .zero)
  }

  func testOverlappingExclusionsNeverToggleProtectedPixelsOn() {
    let bounds = CGRect(x: 0, y: 0, width: 100, height: 100)
    let holes = [CGRect(x: 20, y: 20, width: 40, height: 40), CGRect(x: 40, y: 40, width: 40, height: 40)]
    let regions = RadiusNativeBrowserCardChromePlan.regions(in: bounds, excluding: holes)
    XCTAssertEqual(regions.reduce(CGFloat(0)) { $0+$1.width*$1.height }, 7200)
    for point in [CGPoint(x: 30,y: 30), CGPoint(x: 50,y: 50), CGPoint(x: 70,y: 70)] {
      XCTAssertFalse(regions.contains { $0.contains(point) })
    }
    for (index, a) in regions.enumerated() { for b in regions.dropFirst(index+1) {
      XCTAssertTrue(a.intersection(b).isEmpty)
    }}
  }

  func testInvalidRectanglesFailClosedAndEmptyPathsStayEmpty() {
    for rect in [CGRect(x: CGFloat.nan, y: 0, width: 20, height: 20),
                 CGRect(x: 0, y: 0, width: CGFloat.infinity, height: 20), CGRect(x: 0,y: 0,width: -1,height: 20)] {
      XCTAssertFalse(RadiusNativeBrowserCardChromePlan.valid(rect))
      XCTAssertTrue(RadiusNativeBrowserCardChromePlan.regions(in: CGRect(x: 0,y: 0,width: 40,height: 40), excluding: [rect]).isEmpty)
    }
    XCTAssertTrue(RadiusNativeBrowserCardPath.rounded(.zero, radius: 6).isEmpty)
    XCTAssertTrue(RadiusNativeBrowserCardPath.topRounded(.zero, radius: 6).isEmpty)
  }

  func testOutsideAndEmptyExclusionsDoNotChangeMask() {
    let bounds = CGRect(x: 3, y: 4, width: 40, height: 50)
    XCTAssertEqual(RadiusNativeBrowserCardChromePlan.regions(in: bounds,
      excluding: [.zero,CGRect(x: 100,y: 100,width: 20,height: 20)]), [bounds])
    XCTAssertTrue(RadiusNativeBrowserCardChromePlan.regions(in: bounds,
      excluding: [bounds.insetBy(dx: -1,dy: -1)]).isEmpty)
  }

  func testDeterministicMaskPartitionMatchesUnionOfAllHoles() {
    let bounds = CGRect(x: 0, y: 0, width: 80, height: 60)
    for seed in 0..<20 {
      let holes: [CGRect] = (0..<6).map { n in
        let x = (seed*7+n*13)%90-5, y = (seed*11+n*17)%70-5
        return CGRect(x: CGFloat(x), y: CGFloat(y), width: CGFloat(21+n), height: CGFloat(19+n))
      }
      let regions = RadiusNativeBrowserCardChromePlan.regions(in: bounds, excluding: holes)
      for x in stride(from: 0.5, to: 80.0, by: 3) { for y in stride(from: 0.5,to: 60.0,by: 3) {
        let point = CGPoint(x: x,y: y)
        XCTAssertEqual(regions.contains { $0.contains(point) }, !holes.contains { $0.contains(point) })
      }}
    }
  }

  func testTopRoundedPathKeepsSquareBottomCorners() {
    let rect = CGRect(x: 10, y: 20, width: 80, height: 38)
    let path = RadiusNativeBrowserCardPath.topRounded(rect, radius: 6)
    XCTAssertFalse(path.contains(CGPoint(x: 10.2,y: 20.2)))
    XCTAssertTrue(path.contains(CGPoint(x: 10.2,y: 57.8)))
    XCTAssertTrue(path.contains(CGPoint(x: 50,y: 20.5)))
    XCTAssertFalse(path.contains(CGPoint(x: 50,y: 19.5)))
  }

  func testFocusRingAndInsetEdgePathsRetainHoles() {
    let frame = CGRect(x: 20, y: 20, width: 80, height: 60)
    let ring = RadiusNativeBrowserCardFocusRing(frame: frame, accent: accent).path
    XCTAssertTrue(ring.contains(CGPoint(x: 18,y: 50), using: .evenOdd))
    XCTAssertFalse(ring.contains(CGPoint(x: 15,y: 50), using: .evenOdd))
    XCTAssertFalse(ring.contains(CGPoint(x: 40,y: 50), using: .evenOdd))
    let edge = RadiusNativeBrowserCardPath.insetEdge(frame, offsetY: 1)
    XCTAssertTrue(edge.contains(CGPoint(x: 50,y: 20.5),using: .evenOdd))
    XCTAssertFalse(edge.contains(CGPoint(x: 50,y: 22),using: .evenOdd))
  }

  func testFocusRingTouchesEveryPaneEdgeWithConcentricCorners() {
    for frame in [CGRect(x: 20, y: 20, width: 80, height: 60),
      CGRect(x: 20.5, y: 20.25, width: 320.5, height: 640.75)] {
      let ring = RadiusNativeBrowserCardFocusRing(frame: frame, accent: accent).path
      let bounds = ring.boundingBoxOfPath
      XCTAssertEqual(bounds.minX, frame.minX - 3, accuracy: 0.000001)
      XCTAssertEqual(bounds.minY, frame.minY - 3, accuracy: 0.000001)
      XCTAssertEqual(bounds.maxX, frame.maxX + 3, accuracy: 0.000001)
      XCTAssertEqual(bounds.maxY, frame.maxY + 3, accuracy: 0.000001)
      for distance: CGFloat in [-0.25, 0.25, 2.75, 3.25] {
        let inRing = distance > 0 && distance < 3
        for point in [CGPoint(x: frame.minX - distance, y: frame.midY),
          CGPoint(x: frame.maxX + distance, y: frame.midY),
          CGPoint(x: frame.midX, y: frame.minY - distance),
          CGPoint(x: frame.midX, y: frame.maxY + distance)] {
          XCTAssertEqual(ring.contains(point, using: .evenOdd), inRing, "\(frame), \(point)")
        }
        let radius = RadiusNativePageCorners.radius
        let diagonal = (radius + distance) / sqrt(2)
        for xSign: CGFloat in [-1, 1] { for ySign: CGFloat in [-1, 1] {
          let center = CGPoint(x: xSign < 0 ? frame.minX + radius : frame.maxX - radius,
            y: ySign < 0 ? frame.minY + radius : frame.maxY - radius)
          let point = CGPoint(x: center.x + xSign * diagonal, y: center.y + ySign * diagonal)
          XCTAssertEqual(ring.contains(point, using: .evenOdd), inRing, "\(frame), \(point)")
        }}
      }
    }
  }

  func testFocusRingPaintHasNoPixelGapAtStandardAndRetinaScale() throws {
    let ring = RadiusNativeBrowserCardFocusRing(
      frame: CGRect(x: 8, y: 8, width: 24, height: 24), accent: accent).path
    for scale in [1, 2] {
      let size = 40 * scale
      var bytes = [UInt8](repeating: 0, count: size * size * 4)
      try bytes.withUnsafeMutableBytes { data in
        let context = try XCTUnwrap(CGContext(data: data.baseAddress, width: size, height: size,
          bitsPerComponent: 8, bytesPerRow: size * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue))
        context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
        context.setAllowsAntialiasing(false)
        context.setFillColor(CGColor(gray: 1, alpha: 1))
        context.addPath(ring); context.fillPath(using: .evenOdd)
      }
      for pixel in 0..<size {
        let painted = (5 * scale..<8 * scale).contains(pixel) || (32 * scale..<35 * scale).contains(pixel)
        for (x, y) in [(pixel, 20 * scale), (20 * scale, pixel)] {
          XCTAssertEqual(bytes[(y * size + x) * 4 + 3], painted ? 255 : 0,
            "\(scale)x pixel (\(x), \(y))")
        }
      }
    }
  }

  func testNativePaintRequiresExactSuccessfulReceiptAndRejectsLateResults() {
    typealias Token = RadiusNativeBrowserCardPresentationGate.Token
    let a = Token(shellID: "owned",layoutRevision: 1,nativeLayoutRevision: 2,sequence: 3)
    let b = Token(shellID: "owned",layoutRevision: 2,nativeLayoutRevision: 2,sequence: 4)
    var gate = RadiusNativeBrowserCardPresentationGate()
    XCTAssertFalse(gate.mayPaint); XCTAssertFalse(gate.acknowledge(a,succeeded: true))
    gate.prepare(a); XCTAssertFalse(gate.mayPaint)
    XCTAssertTrue(gate.acknowledge(a,succeeded: true)); XCTAssertTrue(gate.mayPaint)
    gate.prepare(b); XCTAssertFalse(gate.mayPaint)
    XCTAssertFalse(gate.acknowledge(a,succeeded: false)); XCTAssertFalse(gate.mayPaint)
    XCTAssertTrue(gate.acknowledge(b,succeeded: true)); XCTAssertTrue(gate.mayPaint)
    XCTAssertFalse(gate.acknowledge(b,succeeded: false)); XCTAssertTrue(gate.mayPaint)
    gate.prepare(a); XCTAssertFalse(gate.mayPaint, "Even token reuse must obtain a fresh receipt")
  }

  func testFailedOrClearedPaintGateCannotBePromotedByDuplicateReply() {
    let token = RadiusNativeBrowserCardPresentationGate.Token(shellID: "owned",layoutRevision: 1,nativeLayoutRevision: 2,sequence: 1)
    var gate = RadiusNativeBrowserCardPresentationGate(); gate.prepare(token)
    XCTAssertTrue(gate.acknowledge(token,succeeded: false)); XCTAssertFalse(gate.mayPaint)
    XCTAssertTrue(gate.pendingRejected)
    XCTAssertFalse(gate.acknowledge(token,succeeded: true)); XCTAssertFalse(gate.mayPaint)
    let newer = RadiusNativeBrowserCardPresentationGate.Token(shellID: "owned",layoutRevision: 2,nativeLayoutRevision: 3,sequence: 2)
    gate.prepare(newer)
    XCTAssertFalse(gate.pendingRejected)
    XCTAssertFalse(gate.acknowledge(token, succeeded: false))
    XCTAssertFalse(gate.pendingRejected, "A stale rejection must not cancel a newer handoff")
    XCTAssertTrue(gate.acknowledge(newer, succeeded: true))
    XCTAssertFalse(gate.pendingRejected)
    XCTAssertFalse(gate.acknowledge(token,succeeded: true)); XCTAssertTrue(gate.mayPaint)
    gate.clear(); XCTAssertFalse(gate.acknowledge(token,succeeded: true)); XCTAssertFalse(gate.mayPaint)
  }

  func testRealCoreGraphicsMaskLeavesOwnedContentPixelsTransparent() throws {
    let regions = RadiusNativeBrowserCardChromePlan.regions(in: CGRect(x: 0,y: 0,width: 16,height: 16),
      excluding: [CGRect(x: 2,y: 2,width: 8,height: 8),CGRect(x: 6,y: 6,width: 8,height: 8)])
    // A detached Quartz bitmap starts bottom-left; the native chrome uses a
    // flipped AppKit view. Verify both coordinate mappings, not a mirrored oracle.
    for flipped in [false, true] {
      var bytes = [UInt8](repeating: 0, count: 16*16*4)
      try bytes.withUnsafeMutableBytes { data in
        let context = try XCTUnwrap(CGContext(data: data.baseAddress, width: 16, height: 16,
          bitsPerComponent: 8, bytesPerRow: 16*4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue|CGBitmapInfo.byteOrder32Big.rawValue))
        if flipped { context.translateBy(x: 0, y: 16); context.scaleBy(x: 1, y: -1) }
        context.setAllowsAntialiasing(false); context.setFillColor(CGColor(gray: 1,alpha: 1))
        context.addRects(regions); context.fillPath()
      }
      for row in 0..<16 { for x in 0..<16 {
        let y = flipped ? row : 15-row
        let excluded = (2..<10).contains(x) && (2..<10).contains(y) || (6..<14).contains(x) && (6..<14).contains(y)
        XCTAssertEqual(bytes[(row*16+x)*4+3], excluded ? 0 : 255)
      }}
    }
  }

  @MainActor func testLowGraphicsModePreservesSplitHeadersAndFocusOutlineWithoutMasksOrShadows() throws {
    let splitPlan = try XCTUnwrap(split(splitInput(), dark: false))
    let view = RadiusNativeBrowserCardChromeView(frame: splitPlan.bounds, lowGraphics: true)
    view.update(splitPlan)
    XCTAssertFalse(view.isHidden, "split panes need header fills and focus outline in low-graphics mode")
    XCTAssertNil(view.layer?.mask, "low-graphics mode must skip the full-window exclusion mask")

    let firstKey = try XCTUnwrap(splitPlan.cards.first(where: { $0.header != nil })?.key)
    XCTAssertNotNil(view.debugHeaderColor(key: firstKey), "split header must keep a solid background fill")

    let sampled = RadiusNativePaneHeaderAppearance(argb: 0xff14171f)
    view.setHeaderAppearance(sampled, key: firstKey, animated: false)
    XCTAssertEqual(view.debugHeaderColor(key: firstKey), sampled.background.cgColor,
      "split header background must follow sampled page color so contrasting header text stays readable")

    let sublayers = view.layer?.sublayers ?? []
    var focusRingLayer: CAShapeLayer?
    for container in sublayers {
      if let shape = container.sublayers?.first as? CAShapeLayer, shape.fillRule == .evenOdd, shape.path != nil {
        focusRingLayer = shape
        break
      }
    }
    XCTAssertNotNil(focusRingLayer, "focused split pane must retain its outline in low-graphics mode")
    XCTAssertFalse(focusRingLayer?.superlayer?.isHidden ?? true)

    let singlePlan = try XCTUnwrap(single(bookmarks: false, dark: false))
    let singleNoChrome = RadiusNativeBrowserCardChromePlan(
      bounds: singlePlan.bounds,
      frame: singlePlan.frame,
      cards: singlePlan.cards.map { card in
        RadiusNativeBrowserCardPaint(
          key: card.key,
          frame: card.frame,
          radius: 0,
          fill: card.fill,
          border: .rgb255(0, 0, 0, alpha: 0),
          borderWidth: 0,
          shadows: [],
          shadowRadius: 0,
          header: nil,
          headerFill: card.headerFill,
          separator: nil,
          separatorColor: card.separatorColor,
          topEdge: card.topEdge,
          bottomEdge: card.bottomEdge)
      },
      focusRing: nil,
      protectedContent: singlePlan.protectedContent,
      paintRegions: singlePlan.paintRegions,
      contentClips: singlePlan.contentClips)
    view.update(singleNoChrome)
    XCTAssertTrue(view.isHidden, "single-pane card with no header, border, or focus ring stays hidden in low-graphics mode")
  }
}

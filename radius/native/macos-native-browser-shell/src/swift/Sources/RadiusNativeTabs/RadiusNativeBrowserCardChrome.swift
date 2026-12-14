import CoreGraphics
import Foundation

/// Production Radius values. No NSColor, CSS parser, browser model or window IO.
struct RadiusNativeBrowserCardTheme: Equatable, Sendable {
  let dark: Bool
  let privateBrowsing: Bool
  var urlTheme: RadiusNativeURLBarTheme { .init(dark: dark, privateBrowsing: privateBrowsing) }
  var pane: RadiusNativeRGBA {
    if privateBrowsing { return dark ? .rgb255(12, 11, 18) : .rgb255(17, 16, 25) }
    return dark ? .rgb255(15, 15, 15) : .rgb255(252, 252, 251)
  }
  var topEdge: RadiusNativeRGBA {
    (privateBrowsing ? RadiusNativeRGBA.rgb255(213, 204, 255) : .white).withAlpha(dark ? 0.16*0.58 : 0)
  }
  var bottomEdge: RadiusNativeRGBA {
    (privateBrowsing ? RadiusNativeRGBA.rgb255(213, 204, 255) : .white).withAlpha(dark ? (privateBrowsing ? 0.08 : 0.085)*0.82 : 0)
  }
  var outerShadows: [RadiusNativeShadowStyle] {
    dark ? [shadow(0, 1, 3, 0.28), shadow(0, 5, 16, 0.24)]
      : [shadow(0, 1, 2, 0.07), shadow(0, 5, 16, 0.08)]
  }
  var cellShadows: [RadiusNativeShadowStyle] {
    dark ? insetCardShadows : [shadow(0, 1, 2, 0.035), shadow(0, 3, 10, 0.04)]
  }
  var insetCardShadows: [RadiusNativeShadowStyle] {
    dark ? [shadow(1, 0, 3, 0.10), shadow(0, 1, 3, 0.12), shadow(0, 2, 6, 0.08)]
      : [shadow(1, 0, 3, 0.03), shadow(0, 1, 3, 0.04), shadow(0, 2, 6, 0.03)]
  }
  private func shadow(_ x: Double, _ y: Double, _ blur: Double, _ alpha: Double) -> RadiusNativeShadowStyle {
    .init(blur: blur, offsetX: x, offsetY: y, color: .black.withAlpha(alpha))
  }
}

struct RadiusNativeBrowserCardPaint: Equatable, Sendable {
  let key: String
  let frame: CGRect
  let radius: CGFloat
  let fill: RadiusNativeRGBA
  let border: RadiusNativeRGBA
  let borderWidth: CGFloat
  let shadows: [RadiusNativeShadowStyle]
  let shadowRadius: CGFloat
  let header: CGRect?
  let headerFill: RadiusNativeRGBA
  let separator: CGRect?
  let separatorColor: RadiusNativeRGBA
  let topEdge: RadiusNativeRGBA
  let bottomEdge: RadiusNativeRGBA
  let clipToFrame: Bool
}

struct RadiusNativeBrowserCardFocusRing: Equatable, Sendable {
  let frame: CGRect
  let accent: RadiusNativeRGBA

  var path: CGPath {
    // Share the pane's exact rounded edge; keep the 3-point ring outside it.
    RadiusNativeBrowserCardPath.ring(frame: frame, innerSpread: 0, outerSpread: 3)
  }
}

/// Presentation only. Existing AppKit geometry and identity-fenced viewport
/// projection remain authoritative. A missing/partial context yields no paint.
struct RadiusNativeBrowserCardChromePlan: Equatable, Sendable {
  let bounds: CGRect
  let frame: CGRect
  let cards: [RadiusNativeBrowserCardPaint]
  let focusRing: RadiusNativeBrowserCardFocusRing?
  let protectedContent: [CGRect]
  let paintRegions: [CGRect]
  let contentClips: [RadiusNativeBrowserCardContentClip]

  var paintPath: CGPath {
    let paintBounds = frame.insetBy(dx: -RadiusNativeBrowserGeometryEngine.outerInset,
      dy: -RadiusNativeBrowserGeometryEngine.outerInset).intersection(bounds)
    let path = CGMutablePath()
    path.addRect(paintBounds)
    // Exact counter-wound holes avoid boolean-path curve approximation. Native
    // receipts authorize the hosted integer-DIP shape, not its logical bounds.
    // make() rejects overlapping hosted rectangles before constructing holes.
    for clip in contentClips {
      path.addPath(clip.path(in: clip.hostedFrame))
    }
    return path
  }

  static func make(geometry: RadiusNativeBrowserGeometryLayout,
    single: RadiusNativeSinglePaneLayout, activeTabID: Int?,
    panes: [RadiusNativeSplitPaneGeometry], contexts: [RadiusNativeFocusedSplitPaneToolbarContext],
    splitViewports: [RadiusNativeBrowserSplitViewportGeometry], dark: Bool,
    accent: RadiusNativeRGBA, hidden: Bool) -> Self? {
    guard !hidden, let frame = geometry.browserCardFrame, valid(frame), !frame.isEmpty,
      valid(geometry.windowContentBounds), !geometry.windowContentBounds.isEmpty else { return nil }
    var cards: [RadiusNativeBrowserCardPaint] = [], protected: [CGRect] = []
    var contentClips: [RadiusNativeBrowserCardContentClip] = []
    var focus: RadiusNativeBrowserCardFocusRing?
    if geometry.enabled {
      guard single.enabled, geometry.targetWebContentsId == activeTabID,
        single.targetWebContentsId == activeTabID, activeTabID != nil,
        panes.isEmpty, let viewport = geometry.viewportRect, valid(viewport),
        geometry.toolbarFrame.map(valid) ?? (geometry.addressBarFrame != nil) else { return nil }
      let theme = RadiusNativeBrowserCardTheme(dark: dark, privateBrowsing: single.siteActionPrivateBrowsing)
      protected.append(protectedRect(viewport))
      contentClips.append(.init(frame: viewport, corners: RadiusNativePageCorners.viewport(
        fullscreen: false, split: false, hasToolbar: geometry.toolbarFrame != nil)))
      cards.append(card(key: "single", frame: frame, radius: RadiusNativePageCorners.radius, theme: theme,
        header: geometry.toolbarFrame, hasSeparator: false,
        borderWidth: 0, shadows: theme.outerShadows,
        shadowRadius: 8, clipToFrame: false))
    } else {
      guard panes.count >= 2, contexts.count == panes.count, splitViewports.count == panes.count,
        Set(panes.map(\.cellId)).count == panes.count,
        Set(panes.map(\.tabId)).count == panes.count,
        Set(contexts.map { $0.pane.cellId }).count == panes.count,
        Set(splitViewports.map(\.cellId)).count == panes.count else { return nil }
      // Split panes are independent cards on the window glass. Do not paint a
      // shared frame (or shared shadow) across their gutters and rounded corners.
      let contextByCell = Dictionary(uniqueKeysWithValues: contexts.map { ($0.pane.cellId, $0) })
      let viewportByCell = Dictionary(uniqueKeysWithValues: splitViewports.map { ($0.cellId, $0) })
      for pane in panes {
        guard valid(pane.frame), !pane.frame.isEmpty,
          let context = contextByCell[pane.cellId], context.pane == pane,
          context.presentation.cellId == pane.cellId, context.presentation.tabId == pane.tabId,
          context.presentation.viewportHostingEligible,
          let viewport = viewportByCell[pane.cellId], viewport.tabId == pane.tabId,
          viewport.targetWebContentsId == pane.tabId, valid(viewport.viewportRect.cgRect) else { return nil }
        let theme = RadiusNativeBrowserCardTheme(dark: dark, privateBrowsing: context.presentation.siteActionPrivateBrowsing)
        let contentFrame = pane.frame.insetBy(dx: 1, dy: 1)
        let toolbarHeight = RadiusNativeBrowserGeometryEngine.addressBarHeight
          + RadiusNativeBrowserGeometryEngine.toolbarVerticalInset*2
          + (context.showsBookmarksBar ? 0 : RadiusNativeBrowserGeometryEngine.toolbarBorderHeight)
        let header = CGRect(x: contentFrame.minX, y: contentFrame.minY, width: max(0, contentFrame.width),
          height: min(max(0, contentFrame.height), toolbarHeight))
        protected.append(protectedRect(viewport.viewportRect.cgRect))
        contentClips.append(.init(frame: viewport.viewportRect.cgRect,
          corners: RadiusNativePageCorners.viewport(fullscreen: false, split: true, hasToolbar: true)))
        cards.append(card(key: RadiusNativeURLBarTarget(tabID: pane.tabId, cellID: pane.cellId).identity,
          frame: pane.frame, radius: RadiusNativePageCorners.radius, theme: theme,
          header: header, hasSeparator: false,
          borderWidth: 1, shadows: pane.focused ? [] : theme.cellShadows,
          shadowRadius: pane.focused ? 2 : 6, clipToFrame: true, focused: pane.focused))
        if pane.focused {
          guard focus == nil, pane.tabId == activeTabID else { return nil }
          focus = .init(frame: pane.frame, accent: accent.withAlpha(accent.alpha*0.54))
        }
      }
    }
    for (index, clip) in contentClips.enumerated() {
      guard !contentClips.dropFirst(index + 1).contains(where: {
        !clip.hostedFrame.intersection($0.hostedFrame).isEmpty
      }) else { return nil }
    }
    // The production window-content container clips shadows at the sidebar /
    // browser boundary. Do not cast native card ink over the sidebar or chat.
    let paintBounds = frame.insetBy(dx: -RadiusNativeBrowserGeometryEngine.outerInset,
      dy: -RadiusNativeBrowserGeometryEngine.outerInset).intersection(geometry.windowContentBounds)
    guard contentClips.allSatisfy({ $0.hostedFrame.isEmpty || paintBounds.contains($0.hostedFrame) })
    else { return nil }
    return .init(bounds: geometry.windowContentBounds, frame: frame, cards: cards,
      focusRing: focus, protectedContent: protected,
      paintRegions: regions(in: paintBounds, excluding: protected), contentClips: contentClips)
  }

  /// Empty windows have no guest receipt target, but still use the same pane
  /// shadow. Require the complete empty-state predicate, not a missing active ID.
  static func makeEmptyWindow(state: RadiusNativeBrowserShellState,
    geometry: RadiusNativeBrowserGeometryLayout, hidden: Bool) -> Self? {
    guard !hidden, RadiusNativeWindowBackdropGeometry.hasEmptyCanvas(state),
      !geometry.enabled, let frame = geometry.browserCardFrame,
      valid(frame), !frame.isEmpty, valid(geometry.windowContentBounds),
      geometry.windowContentBounds.contains(frame) else { return nil }
    let theme = RadiusNativeBrowserCardTheme(dark: state.dark, privateBrowsing: false)
    let paintBounds = frame.insetBy(dx: -RadiusNativeBrowserGeometryEngine.outerInset,
      dy: -RadiusNativeBrowserGeometryEngine.outerInset).intersection(geometry.windowContentBounds)
    // Chrome sits above the blank view. Exclude its rounded canvas so the card
    // fill cannot cover the illustration, while the shared shadow paints outside.
    let clip = RadiusNativeBrowserCardContentClip(frame: frame,
      corners: RadiusNativePageCorners.viewport(fullscreen: false, split: false, hasToolbar: false))
    return .init(bounds: geometry.windowContentBounds, frame: frame,
      cards: [card(key: "empty-window", frame: frame, radius: RadiusNativePageCorners.radius,
        theme: theme, header: nil, hasSeparator: false, borderWidth: 0,
        shadows: theme.outerShadows, shadowRadius: 8, clipToFrame: false)],
      focusRing: nil, protectedContent: [frame],
      paintRegions: regions(in: paintBounds, excluding: [frame]), contentClips: [clip])
  }

  private static func card(key: String, frame: CGRect, radius: CGFloat, theme: RadiusNativeBrowserCardTheme,
    header: CGRect?, hasSeparator: Bool, borderWidth: CGFloat, shadows: [RadiusNativeShadowStyle],
    shadowRadius: CGFloat, clipToFrame: Bool, focused: Bool = false) -> RadiusNativeBrowserCardPaint {
    let border = theme.urlTheme.subtleBorder
    return .init(key: key, frame: frame, radius: radius, fill: theme.pane,
      border: focused ? .clear : border.withAlpha(border.alpha*0.55), borderWidth: borderWidth,
      shadows: shadows, shadowRadius: shadowRadius, header: header,
      headerFill: theme.urlTheme.chrome,
      separator: header.flatMap { hasSeparator && $0.height >= 1
        ? CGRect(x: $0.minX, y: $0.maxY-1, width: $0.width, height: 1) : nil },
      separatorColor: border, topEdge: theme.topEdge, bottomEdge: theme.bottomEdge, clipToFrame: clipToFrame)
  }

  static func valid(_ rect: CGRect) -> Bool {
    rect.origin.x.isFinite && rect.origin.y.isFinite && rect.width.isFinite && rect.height.isFinite
      && rect.maxX.isFinite && rect.maxY.isFinite && rect.size.width >= 0 && rect.size.height >= 0
  }

  /// The native bridge rounds shared edges to integer DIP. Protect both the
  /// fractional layout and its actual hosted extent during ownership handoff.
  static func protectedRect(_ rect: CGRect) -> CGRect {
    guard !rect.isEmpty else { return rect }
    let rounded = CGRect(x: rect.minX.rounded(), y: rect.minY.rounded(),
      width: max(0, rect.maxX.rounded()-rect.minX.rounded()),
      height: max(0, rect.maxY.rounded()-rect.minY.rounded()))
    return rect.union(rounded)
  }

  /// Disjoint mask rectangles. Unlike an even-odd list of holes, overlapping
  /// exclusions cannot toggle protected web pixels back into the paint area.
  static func regions(in bounds: CGRect, excluding holes: [CGRect]) -> [CGRect] {
    guard valid(bounds), !bounds.isEmpty, holes.allSatisfy(valid) else { return [] }
    var regions = [bounds]
    for hole in holes where !hole.isEmpty {
      regions = regions.flatMap { region in
        let cut = region.intersection(hole)
        guard !cut.isNull, !cut.isEmpty else { return [region] }
        return [
          CGRect(x: region.minX, y: region.minY, width: region.width, height: cut.minY-region.minY),
          CGRect(x: region.minX, y: cut.maxY, width: region.width, height: region.maxY-cut.maxY),
          CGRect(x: region.minX, y: cut.minY, width: cut.minX-region.minX, height: cut.height),
          CGRect(x: cut.maxX, y: cut.minY, width: region.maxX-cut.maxX, height: cut.height)
        ].filter { !$0.isEmpty }
      }
    }
    return regions
  }
}

enum RadiusNativeBrowserCardPath {
  static func rounded(_ frame: CGRect, radius: CGFloat) -> CGPath {
    guard RadiusNativeBrowserCardChromePlan.valid(frame), !frame.isEmpty else { return CGMutablePath() }
    let radius = max(0, min(radius, min(frame.width, frame.height)/2))
    return CGPath(roundedRect: frame, cornerWidth: radius, cornerHeight: radius, transform: nil)
  }
  static func topRounded(_ frame: CGRect, radius: CGFloat) -> CGPath {
    guard RadiusNativeBrowserCardChromePlan.valid(frame), !frame.isEmpty else { return CGMutablePath() }
    let r = max(0, min(radius, min(frame.width/2, frame.height))), path = CGMutablePath()
    path.move(to: .init(x: frame.minX, y: frame.maxY))
    path.addLine(to: .init(x: frame.minX, y: frame.minY+r))
    path.addArc(center: .init(x: frame.minX+r, y: frame.minY+r), radius: r,
      startAngle: .pi, endAngle: .pi*1.5, clockwise: false)
    path.addLine(to: .init(x: frame.maxX-r, y: frame.minY))
    path.addArc(center: .init(x: frame.maxX-r, y: frame.minY+r), radius: r,
      startAngle: -.pi/2, endAngle: 0, clockwise: false)
    path.addLine(to: .init(x: frame.maxX, y: frame.maxY)); path.closeSubpath()
    return path
  }
  static func ring(frame: CGRect, innerSpread: CGFloat, outerSpread: CGFloat) -> CGPath {
    let path = CGMutablePath()
    path.addPath(rounded(frame.insetBy(dx: -outerSpread, dy: -outerSpread), radius: RadiusNativePageCorners.radius+outerSpread))
    path.addPath(rounded(frame.insetBy(dx: -innerSpread, dy: -innerSpread), radius: RadiusNativePageCorners.radius+innerSpread))
    return path
  }
  static func insetEdge(_ frame: CGRect, offsetY: CGFloat, radius: CGFloat = RadiusNativePageCorners.radius) -> CGPath {
    let path = CGMutablePath()
    path.addPath(topRounded(frame, radius: radius))
    path.addPath(topRounded(frame.offsetBy(dx: 0, dy: offsetY), radius: radius))
    return path
  }
}

/// A successful native viewport receipt authorizes paint only for its exact
/// presentation. Late failure/success cannot hide or reveal a newer layout.
struct RadiusNativeBrowserCardPresentationGate {
  struct Token: Equatable {
    let shellID: String
    let layoutRevision: Int
    let nativeLayoutRevision: Int
    let sequence: Int
    init(shellID: String, layoutRevision: Int, nativeLayoutRevision: Int, sequence: Int) {
      self.shellID = shellID; self.layoutRevision = layoutRevision
      self.nativeLayoutRevision = nativeLayoutRevision; self.sequence = sequence
    }
    init(_ geometry: RadiusNativeBrowserGeometry) {
      self.init(shellID: geometry.shellId, layoutRevision: geometry.layoutRevision,
        nativeLayoutRevision: geometry.nativeLayoutRevision, sequence: geometry.sequence)
    }
  }
  private var pending: Token?
  private var accepted: Token?
  private var completed: Token?
  var mayPaint: Bool { pending != nil && pending == accepted }
  var pendingRejected: Bool { pending != nil && pending == completed && pending != accepted }
  mutating func prepare(_ token: Token) {
    if pending != token { completed = nil; accepted = nil }
    pending = token
  }
  @discardableResult mutating func acknowledge(_ token: Token, succeeded: Bool) -> Bool {
    guard pending == token, completed != token else { return false }
    completed = token
    accepted = succeeded ? token : nil
    return true
  }
  mutating func clear() { pending = nil; accepted = nil; completed = nil }
}

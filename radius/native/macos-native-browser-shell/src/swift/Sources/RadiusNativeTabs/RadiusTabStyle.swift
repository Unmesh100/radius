import CoreGraphics
import Foundation
import RadiusPaneKit

/// A renderer-independent sRGB color used by the native tab visual contract.
/// AppKit converts this value at the final paint boundary; tests can therefore
/// validate visual semantics without importing AppKit or treating CSS as a
/// runtime source of truth.
public struct RadiusNativeRGBA: Equatable, Sendable {
  public let red: Double
  public let green: Double
  public let blue: Double
  public let alpha: Double

  public init(red: Double, green: Double, blue: Double, alpha: Double = 1) {
    self.red = red
    self.green = green
    self.blue = blue
    self.alpha = alpha
  }

  public static let clear = RadiusNativeRGBA(red: 0, green: 0, blue: 0, alpha: 0)
  public static let black = RadiusNativeRGBA(red: 0, green: 0, blue: 0)
  public static let white = RadiusNativeRGBA(red: 1, green: 1, blue: 1)

  public static func rgb255(
    _ red: Double,
    _ green: Double,
    _ blue: Double,
    alpha: Double = 1
  ) -> Self {
    RadiusNativeRGBA(
      red: red / 255,
      green: green / 255,
      blue: blue / 255,
      alpha: alpha
    )
  }

  public func withAlpha(_ alpha: Double) -> Self {
    RadiusNativeRGBA(red: red, green: green, blue: blue, alpha: alpha)
  }
}

public struct RadiusNativeShadowStyle: Equatable, Sendable {
  /// CSS-compatible blur diameter. The AppKit adapter converts this to the
  /// CALayer shadow radius used during painting.
  public let blur: Double
  public let offsetX: Double
  public let offsetY: Double
  public let color: RadiusNativeRGBA

  public init(
    blur: Double,
    offsetX: Double,
    offsetY: Double,
    color: RadiusNativeRGBA
  ) {
    self.blur = blur
    self.offsetX = offsetX
    self.offsetY = offsetY
    self.color = color
  }
}

public struct RadiusNativeTabAppearance: Equatable, Sendable {
  public let tabTitleFontSize: Double
  public let headerFontSize: Double
  public let emptyStateFontSize: Double
  public let rowHorizontalPadding: Double
  public let iconTitleGap: Double
  public let iconSize: Double
  public let groupedIconSize: Double
  public let groupHeaderIconSize: Double
  public let closeControlSize: Double
  public let trailingControlRightInset: Double
  public let lightActiveText: RadiusNativeRGBA
  public let lightInactiveText: RadiusNativeRGBA
  public let lightSecondaryText: RadiusNativeRGBA
  public let lightMutedText: RadiusNativeRGBA
  public let lightHoverSurface: RadiusNativeRGBA
  public let lightActiveSurface: RadiusNativeRGBA
  public let darkActiveText: RadiusNativeRGBA
  public let darkInactiveText: RadiusNativeRGBA
  public let darkSecondaryText: RadiusNativeRGBA
  public let darkMutedText: RadiusNativeRGBA
  public let darkHoverSurface: RadiusNativeRGBA
  public let darkActiveSurface: RadiusNativeRGBA
  public let lightActiveShadows: [RadiusNativeShadowStyle]
  public let darkActiveShadows: [RadiusNativeShadowStyle]

  public static let radiusDefaults = RadiusNativeTabAppearance(
    tabTitleFontSize: 13,
    headerFontSize: 13,
    emptyStateFontSize: 11.5,
    rowHorizontalPadding: 8,
    iconTitleGap: 8,
    iconSize: 18,
    groupedIconSize: 16,
    groupHeaderIconSize: 14,
    closeControlSize: 22,
    trailingControlRightInset: 6,
    lightActiveText: .black,
    lightInactiveText: .black,
    lightSecondaryText: .rgb255(64, 64, 64, alpha: 0.76),
    lightMutedText: .rgb255(115, 115, 115),
    lightHoverSurface: .white.withAlpha(0.50),
    lightActiveSurface: .white,
    darkActiveText: .white,
    darkInactiveText: .white.withAlpha(0.70),
    darkSecondaryText: .rgb255(212, 212, 212, alpha: 0.76),
    darkMutedText: .rgb255(163, 163, 163),
    darkHoverSurface: .white.withAlpha(0.105),
    darkActiveSurface: .rgb255(53, 52, 63),
    lightActiveShadows: [
      RadiusNativeShadowStyle(
        blur: 1,
        offsetX: 0,
        offsetY: 1,
        color: .rgb255(15, 23, 42, alpha: 0.06)
      ),
      RadiusNativeShadowStyle(
        blur: 5,
        offsetX: 0,
        offsetY: 2,
        color: .rgb255(15, 23, 42, alpha: 0.05)
      ),
    ],
    darkActiveShadows: [
      RadiusNativeShadowStyle(
        blur: 3,
        offsetX: 0,
        offsetY: 1,
        color: .white.withAlpha(0.18)
      ),
      RadiusNativeShadowStyle(
        blur: 18,
        offsetX: 0,
        offsetY: 8,
        color: .white.withAlpha(0.10)
      ),
    ]
  )

  public func activeText(dark: Bool) -> RadiusNativeRGBA {
    dark ? darkActiveText : lightActiveText
  }

  public func inactiveText(dark: Bool) -> RadiusNativeRGBA {
    dark ? darkInactiveText : lightInactiveText
  }

  public func secondaryText(dark: Bool) -> RadiusNativeRGBA {
    dark ? darkSecondaryText : lightSecondaryText
  }

  public func mutedText(dark: Bool) -> RadiusNativeRGBA {
    dark ? darkMutedText : lightMutedText
  }

  public func hoverSurface(dark: Bool) -> RadiusNativeRGBA {
    dark ? darkHoverSurface : lightHoverSurface
  }

  public func activeSurface(dark: Bool) -> RadiusNativeRGBA {
    dark ? darkActiveSurface : lightActiveSurface
  }

  public func activeShadows(dark: Bool) -> [RadiusNativeShadowStyle] {
    dark ? darkActiveShadows : lightActiveShadows
  }
}

public struct RadiusNativeTabVisualState: Equatable, Sendable {
  public let textColor: RadiusNativeRGBA
  public let backgroundColor: RadiusNativeRGBA
  public let shadows: [RadiusNativeShadowStyle]
  public let closeVisible: Bool
}

/// Neutral recessed tiles, distinct from the raised selected-tab surface.
/// Dia's light sidebar measured L*=90.6 and its resting pinned tiles L*=86.7.
/// A 5.5% black overlay produces a similar ~4.4 L* step on that backdrop,
/// without adding chroma or turning hover back into a white selection surface.
/// Resting native tiles use only the fill, without an outline.
public struct RadiusNativePinnedTabPaint: Equatable, Sendable {
  public let fill: RadiusNativeRGBA

  public static func resolve(dark: Bool, hovered: Bool) -> Self {
    let neutral: RadiusNativeRGBA = dark ? .white : .black
    return .init(fill: neutral.withAlpha(hovered ? 0.085 : 0.055))
  }
}

public struct RadiusNativeFaviconFallbackStyle: Equatable, Sendable {
  public let containerSize: Double
  public let cornerRadius: Double
  public let dotDiameter: Double
  public let backgroundColor: RadiusNativeRGBA
  public let dotColor: RadiusNativeRGBA

  public init(
    containerSize: Double,
    cornerRadius: Double,
    dotDiameter: Double,
    backgroundColor: RadiusNativeRGBA,
    dotColor: RadiusNativeRGBA
  ) {
    self.containerSize = containerSize
    self.cornerRadius = cornerRadius
    self.dotDiameter = dotDiameter
    self.backgroundColor = backgroundColor
    self.dotColor = dotColor
  }
}

/// The native equivalent of Radius's empty favicon chip. This is intentionally
/// expressed as AppKit-independent geometry and color rather than importing
/// renderer CSS into the native runtime.
public enum RadiusNativeFaviconFallbackResolver {
  public static func resolve(
    active: Bool,
    dark: Bool,
    containerSize: Double,
    appearance: RadiusNativeTabAppearance = .radiusDefaults
  ) -> RadiusNativeFaviconFallbackStyle {
    // Selection belongs to the row. Keep the translucent placeholder identical
    // across hover/selection so its chip cannot change before the rim arrives.
    let foreground = appearance.inactiveText(dark: dark)
    return RadiusNativeFaviconFallbackStyle(
      containerSize: containerSize,
      cornerRadius: 4,
      dotDiameter: 9.6,
      backgroundColor: dark
        ? .white.withAlpha(0.08)
        : .black.withAlpha(0.06),
      dotColor: foreground.withAlpha(foreground.alpha * 0.30)
    )
  }
}

public enum RadiusNativeTabVisualResolver {
  public static func resolve(
    active: Bool,
    hovered: Bool,
    focused: Bool,
    dark: Bool,
    supportsClose: Bool,
    loading: Bool,
    appearance: RadiusNativeTabAppearance = .radiusDefaults
  ) -> RadiusNativeTabVisualState {
    let interactive = hovered || focused
    return RadiusNativeTabVisualState(
      textColor: active ? appearance.activeText(dark: dark) : appearance.inactiveText(dark: dark),
      backgroundColor: active
        ? appearance.activeSurface(dark: dark)
        : interactive ? appearance.hoverSurface(dark: dark) : .clear,
      shadows: active ? appearance.activeShadows(dark: dark) : [],
      // Browser loading is not a tab-chrome affordance gate in production.
      // Keep it in the input contract for existing callers, never hide Close.
      closeVisible: supportsClose && interactive
    )
  }
}

/// Native Radius tab styling. This deliberately does not decode values from
/// the renderer or read Radius CSS. AppKit owns its presentation values and
/// parity is enforced by conformance tests and visual comparison.
public struct RadiusNativeTabMetrics: Equatable, Sendable {
  public var sidebarWidth: Double
  public let sidebarMinimumWidth: Double
  public let sidebarMaximumWidth: Double
  public var sidebarHeaderHeight: Double
  public let sidebarFooterHeight: Double
  public var emptyPinnedSectionHeight: Double
  public let projectsHeaderHeight: Double
  public let projectsHeaderEmptyMargin: Double
  public let projectsEmptyRowHeight: Double
  public let projectsBoundaryHeight: Double
  public let tabsHeaderHeight: Double
  public let sectionHeaderHeight: Double
  public let pinnedSectionTopInset: Double
  public let listTopInset: Double
  public let listBottomInset: Double
  public var normalLeftInset: Double
  public var normalRightInset: Double
  public var groupedLeftInset: Double
  public var groupedRightInset: Double
  public var groupHeaderRightInset: Double
  public let rowHeight: Double
  public let rowSpacing: Double
  public let rowCornerRadius: Double
  public let groupHeaderHeight: Double
  public let groupBackgroundBottomPadding: Double
  public func groupSurfaceBottomPadding(collapsed: Bool) -> Double {
    collapsed ? groupBackgroundBottomPadding / 2 : groupBackgroundBottomPadding
  }
  public let groupSpacerHeight: Double
  public let pinnedTileHeight: Double
  public let pinnedTileMinimumWidth: Double
  public let pinnedTileSpacing: Double
  public let pinnedTileCornerRadius: Double
  public let pinnedSectionBottomInset: Double

  public static let radiusDefaults = RadiusNativeTabMetrics(
    sidebarWidth: 220,
    sidebarMinimumWidth: 180,
    sidebarMaximumWidth: 360,
    sidebarHeaderHeight: 40,
    sidebarFooterHeight: 42,
    emptyPinnedSectionHeight: 1,
    projectsHeaderHeight: 30,
    projectsHeaderEmptyMargin: 4,
    projectsEmptyRowHeight: 88,
    projectsBoundaryHeight: 8,
    tabsHeaderHeight: 30,
    sectionHeaderHeight: 34,
    pinnedSectionTopInset: 8,
    listTopInset: 8,
    listBottomInset: 4,
    normalLeftInset: 8,
    normalRightInset: 2,
    groupedLeftInset: 32,
    // Match the ordinary row's outer edge, with six points inside the group.
    groupedRightInset: 8,
    groupHeaderRightInset: 2,
    rowHeight: 34,
    rowSpacing: 4,
    rowCornerRadius: 12,
    groupHeaderHeight: 34,
    groupBackgroundBottomPadding: 8,
    groupSpacerHeight: 4,
    pinnedTileHeight: 40,
    pinnedTileMinimumWidth: 50,
    pinnedTileSpacing: 6,
    pinnedTileCornerRadius: 11,
    pinnedSectionBottomInset: 8
  )
}

/// Curve for an eased tab-row move or fade.
public enum RadiusRowEasing: Equatable, Sendable {
  /// Snappy ease-out-quint for ordinary tab and group mutations.
  case standard
  /// Even deceleration for a folder opening or closing like a drawer.
  case disclosure
}

public struct RadiusNativeMotionConfiguration: Equatable, Sendable {
  /// Default for short interaction animations; keep in sync with AGENTS.md.
  public static let interactionDurationMilliseconds = PaneTiming.interactionDurationMilliseconds

  // A released trackpad swipe carries finger velocity into a full-page landing.
  // A 0.20 s critical response covers about half its distance in 50 ms from rest.
  static let spaceSwipeSpringResponse: Double = 0.20

  // The requested create-Space page entrance traverses nearly a full sidebar
  // after elastic overdrag. Give that navigation a readable deceleration tail;
  // short feedback still uses 80 ms.
  static let spaceCreationDurationMilliseconds: Double = 240

  // Arc hover-reference capture: ~1.5% overshoot, settled within 200–225 ms.
  // This requested drawer reveal is the exception to short interaction timing.
  static let sidebarRevealDurationMilliseconds: Double = 220
  // Requested softer full-drawer dismissal: give the easing tail time to settle.
  // This is motion duration, not an input delay or hover debounce.
  static let sidebarDismissDurationMilliseconds: Double = 160
  static let sidebarSpringResponse: Double = 0.16
  static let sidebarSpringDampingRatio: Double = 0.80
  // Requested: a folder opens and closes like a drawer. Its edge travels with
  // the rows below while its chats fade under that edge. At 80 ms ease-out-quint
  // 41% of the travel landed in the first 120 Hz frame, and rows below slid
  // across chats that were still visible.
  static let groupDisclosureDurationMilliseconds: Double = 180
  static let groupDisclosureFadeFraction: Double = 0.7

  public let rowDurationMilliseconds: Double
  public let fastDurationMilliseconds: Double
  public let collapseDurationMilliseconds: Double
  public let dragProjectionDurationMilliseconds: Double
  public let dragLandingDurationMilliseconds: Double
  public let springResponse: Double
  public let springDampingRatio: Double
  public let dragLiftScale: Double
  public let dragLiftShadowOpacity: Double
  public let reducedMotion: Bool
  /// Curve of eased row moves and fades driven by this configuration.
  public var rowEasing: RadiusRowEasing = .standard
  /// Share of a group transition over which leaving and arriving rows fade.
  public var groupFadeFraction: Double = 1

  public static let radiusDefaults = RadiusNativeMotionConfiguration(
    rowDurationMilliseconds: 200,
    fastDurationMilliseconds: interactionDurationMilliseconds,
    collapseDurationMilliseconds: 220,
    dragProjectionDurationMilliseconds: 150,
    dragLandingDurationMilliseconds: interactionDurationMilliseconds,
    springResponse: 0.30,
    springDampingRatio: 0.82,
    dragLiftScale: 1.015,
    dragLiftShadowOpacity: 0.18,
    reducedMotion: false
  )

  /// Coordinate group rows, section chrome and container fades without giving
  /// a grouped create/close a long tail compared with an ordinary tab mutation.
  var groupTransitionDurationMilliseconds: Double { fastDurationMilliseconds }

  /// A folder opening or closing (see `groupDisclosureDurationMilliseconds`).
  var forGroupDisclosure: Self {
    var result = RadiusNativeMotionConfiguration(
      rowDurationMilliseconds: rowDurationMilliseconds,
      fastDurationMilliseconds: Self.groupDisclosureDurationMilliseconds,
      collapseDurationMilliseconds: collapseDurationMilliseconds,
      dragProjectionDurationMilliseconds: dragProjectionDurationMilliseconds,
      dragLandingDurationMilliseconds: dragLandingDurationMilliseconds,
      springResponse: springResponse,
      springDampingRatio: springDampingRatio,
      dragLiftScale: dragLiftScale,
      dragLiftShadowOpacity: dragLiftShadowOpacity,
      reducedMotion: reducedMotion
    )
    result.rowEasing = .disclosure
    result.groupFadeFraction = Self.groupDisclosureFadeFraction
    return result
  }

  /// Ordinary tabs share the short-interaction timing with group transitions.
  /// Scale travel and fade response together, preserving interruption policy.
  /// This is not the shared chrome/hover/drag spring configuration.
  var forTabRowTransitions: Self {
    let timeScale = rowDurationMilliseconds > 0
      ? fastDurationMilliseconds / rowDurationMilliseconds : 0
    return RadiusNativeMotionConfiguration(
      rowDurationMilliseconds: fastDurationMilliseconds,
      fastDurationMilliseconds: fastDurationMilliseconds,
      collapseDurationMilliseconds: collapseDurationMilliseconds,
      dragProjectionDurationMilliseconds: dragProjectionDurationMilliseconds,
      dragLandingDurationMilliseconds: dragLandingDurationMilliseconds,
      springResponse: springResponse * timeScale,
      springDampingRatio: springDampingRatio,
      dragLiftScale: dragLiftScale,
      dragLiftShadowOpacity: dragLiftShadowOpacity,
      reducedMotion: reducedMotion
    ).withCurve(of: self)
  }

  public func respectingReducedMotion(_ reducedMotion: Bool) -> Self {
    RadiusNativeMotionConfiguration(
      rowDurationMilliseconds: rowDurationMilliseconds,
      fastDurationMilliseconds: fastDurationMilliseconds,
      collapseDurationMilliseconds: collapseDurationMilliseconds,
      dragProjectionDurationMilliseconds: dragProjectionDurationMilliseconds,
      dragLandingDurationMilliseconds: dragLandingDurationMilliseconds,
      springResponse: springResponse,
      springDampingRatio: springDampingRatio,
      dragLiftScale: dragLiftScale,
      dragLiftShadowOpacity: dragLiftShadowOpacity,
      reducedMotion: reducedMotion
    ).withCurve(of: self)
  }

  private func withCurve(of source: Self) -> Self {
    var result = self
    result.rowEasing = source.rowEasing
    result.groupFadeFraction = source.groupFadeFraction
    return result
  }
}

public struct RadiusNativeTabStyle: Equatable, Sendable {
  public let metrics: RadiusNativeTabMetrics
  public let motion: RadiusNativeMotionConfiguration
  public let appearance: RadiusNativeTabAppearance

  public static let radius = RadiusNativeTabStyle(
    metrics: .radiusDefaults,
    motion: .radiusDefaults,
    appearance: .radiusDefaults
  )

  /// The Arc-reference layout retains Radius colors, glyphs, group ownership,
  /// and motion, but reserves a native navigation/address header in the sidebar.
  public static let sidebarBrowser: RadiusNativeTabStyle = {
    var metrics = RadiusNativeTabMetrics.radiusDefaults
    metrics.sidebarHeaderHeight = 88
    // Empty favorites have no onboarding card or reserved vertical space.
    // Real pinned tiles still contribute their measured section height.
    metrics.emptyPinnedSectionHeight = 0
    return .init(metrics: metrics, motion: .radiusDefaults, appearance: .radiusDefaults)
  }()

  public func metrics(sidebarWidth: Double, sidebarOnRight: Bool = false, floating _: Bool = false) -> RadiusNativeTabMetrics {
    var resolved = metrics
    resolved.sidebarWidth = min(
      metrics.sidebarMaximumWidth,
      max(metrics.sidebarMinimumWidth, sidebarWidth)
    )
    if sidebarOnRight {
      // The drawer frame includes the page gutter. Keep a single content
      // coordinate system while its material changes between peek and docked.
      resolved.normalLeftInset = Double(RadiusNativeBrowserGeometryEngine.outerInset)
      resolved.groupedLeftInset += resolved.normalLeftInset - metrics.normalLeftInset
    }
    return resolved
  }

  public func motion(reducedMotion: Bool) -> RadiusNativeMotionConfiguration {
    motion.respectingReducedMotion(reducedMotion)
  }
}

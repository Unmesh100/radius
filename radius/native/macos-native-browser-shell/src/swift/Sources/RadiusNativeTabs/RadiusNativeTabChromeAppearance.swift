import CoreGraphics
import Foundation

/// Production Radius tab-chrome tokens, independent of browser state and views.
enum RadiusNativeTabChromeControlKind: Equatable, Sendable { case closeTab, closeSplit, group, groupToggle }

struct RadiusNativeTabChromeControlPaint: Equatable, Sendable {
  let foreground: RadiusNativeRGBA
  let background: RadiusNativeRGBA
  let cornerRadius: CGFloat
  let duration: Double
}

enum RadiusNativeTabChromeAppearance {
  /// CSS color-mix in sRGB uses premultiplied alpha. A weight sum below one
  /// additionally reduces alpha; 78% +8% must not become an opaque gray fill.
  static func mix(_ first: RadiusNativeRGBA, _ a: Double,
                  _ second: RadiusNativeRGBA, _ b: Double) -> RadiusNativeRGBA {
    let alpha = first.alpha*a + second.alpha*b
    guard alpha > 0 else { return .clear }
    return .init(red:(first.red*first.alpha*a+second.red*second.alpha*b)/alpha,
      green:(first.green*first.alpha*a+second.green*second.alpha*b)/alpha,
      blue:(first.blue*first.alpha*a+second.blue*second.alpha*b)/alpha,alpha:alpha)
  }

  static func paint(kind: RadiusNativeTabChromeControlKind, active: Bool,
      dark: Bool, profileTint: RadiusNativeRGBA, hovered: Bool, enabled: Bool,
      reducedMotion: Bool, appearance: RadiusNativeTabAppearance = .radiusDefaults) -> RadiusNativeTabChromeControlPaint {
    let hovered = hovered && enabled
    let foreground: RadiusNativeRGBA, background: RadiusNativeRGBA
    switch kind {
    case .closeTab:
      foreground = dark ? .white.withAlpha(active ? 0.98 : 0.94)
        : (active ? appearance.activeText(dark:false) : appearance.inactiveText(dark:false))
            .withAlpha(hovered ? 1 : 0.72)
      background = hovered ? closeHoverBackground(dark: dark) : .clear
    case .closeSplit, .group, .groupToggle:
      let isGroup = kind == .group || kind == .groupToggle
      let base = isGroup ? RadiusNativeGroupHeaderPalette.foreground(dark:dark)
        : (active ? appearance.activeText(dark:dark) : appearance.inactiveText(dark:dark))
      foreground = base.withAlpha(base.alpha * (hovered ? 1 : isGroup ? 0.75 : 0.70))
      background = !hovered ? .clear : isGroup
        ? groupHoverBackground(dark: dark)
        : closeHoverBackground(dark: dark)
    }
    return .init(foreground:enabled ? foreground : foreground.withAlpha(0.35),
      background:background,cornerRadius:kind == .groupToggle ? 8 : kind == .group ? 7 : 4,
      duration:reducedMotion ? 0 : (kind == .group || kind == .groupToggle) ? 0.12
        : RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000)
  }

  static func groupHoverBackground(dark: Bool) -> RadiusNativeRGBA {
    dark ? .white.withAlpha(0.10) : .black.withAlpha(0.08)
  }

  /// Overlay the actual tab surface instead of mixing in a guessed pale fill,
  /// which can match the selected tab's translucent background almost exactly.
  static func closeHoverBackground(dark: Bool) -> RadiusNativeRGBA {
    dark ? .white.withAlpha(0.15) : .black.withAlpha(0.12)
  }
}

extension RadiusNativeRGBA {
  var chromeCGColor: CGColor {
    CGColor(colorSpace:CGColorSpace(name:CGColorSpace.sRGB)!,
      components:[CGFloat(red),CGFloat(green),CGFloat(blue),CGFloat(alpha)])!
  }
}

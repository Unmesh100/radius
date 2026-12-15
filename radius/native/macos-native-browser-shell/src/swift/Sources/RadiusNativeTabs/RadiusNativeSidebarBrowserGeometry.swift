import CoreGraphics

/// Sidebar-first browser presentation. Committed tabs and viewports remain
/// engine-owned; this contract supplies only native chrome rectangles.
enum RadiusNativeSidebarBrowserGeometry {
  static let navigationCenterY: CGFloat = 24
  static let headerHeight: CGFloat = 88
  static let footerHeight: CGFloat = 44

  static func address(sidebarWidth: CGFloat, sidebarOnRight: Bool = false, floating: Bool = false) -> CGRect {
    // Use the same asymmetric content margins as pinned tiles and ordinary
    // rows. The floating card's window inset is applied separately to the
    // entire sidebar; it must not become extra trailing padding here.
    let metrics = RadiusNativeTabStyle.radius.metrics(sidebarWidth: sidebarWidth, sidebarOnRight: sidebarOnRight, floating: floating)
    let left = CGFloat(metrics.normalLeftInset)
    let right = CGFloat(metrics.normalRightInset)
    return CGRect(x: left, y: 46, width: max(0, sidebarWidth - left - right), height: 36)
  }

  static func navigation(sidebarWidth: CGFloat, sidebarOnRight: Bool = false, floating: Bool = false,
    hasWindowButtons: Bool = false) -> CGRect {
    let field = address(sidebarWidth: sidebarWidth, sidebarOnRight: sidebarOnRight, floating: floating)
    // The left titlebar buttons end at 76pt. Leave a gap before Back.
    let withLights = hasWindowButtons && !sidebarOnRight
    let left = withLights ? 82 : field.minX
    let height: CGFloat = 32
    return CGRect(x: left, y: navigationCenterY - height / 2, width: max(0, field.maxX - left), height: height)
  }

  static func splitToolbar(address: CGRect, close: Bool) -> RadiusNativeToolbarGeometryLayout {
    let closeFrame = close ? CGRect(x: address.maxX - 28, y: address.midY - 14, width: 28, height: 28) : nil
    let maxX = closeFrame.map { $0.minX - 4 } ?? address.maxX
    let field = CGRect(x: min(maxX, address.minX + 64), y: address.minY,
      width: max(0, maxX - address.minX - 64), height: address.height)
    func action(_ index: CGFloat) -> CGRect? {
      let frame = CGRect(x: field.maxX - 4 - 24 - index * 26, y: field.midY - 12, width: 24, height: 24)
      return frame.minX >= field.minX + 32 ? frame : nil
    }
    return .init(omniboxSurfaceFrame: field, omniboxActivationFrame: field,
      splitControlFrame: action(1), pwaControlFrame: nil, bookmarkControlFrame: nil,
      siteControlFrame: action(0), extensionToolbarFrame: nil, terminalControlFrame: nil,
      diffControlFrame: nil, closeSplitControlFrame: closeFrame)
  }

  static func toolbar(sidebarWidth: CGFloat, sidebarOnRight: Bool = false, floating: Bool = false, origin: CGPoint = .zero) -> RadiusNativeToolbarGeometryLayout {
    let field = address(sidebarWidth: sidebarWidth, sidebarOnRight: sidebarOnRight, floating: floating).offsetBy(dx: origin.x, dy: origin.y)
    return .init(omniboxSurfaceFrame: field,
      omniboxActivationFrame: CGRect(x: field.minX, y: field.minY,
        width: max(0, field.width - 60), height: field.height),
      splitControlFrame: nil, pwaControlFrame: nil, bookmarkControlFrame: nil,
      siteControlFrame: CGRect(x: field.maxX - 30, y: field.midY - 12, width: 24, height: 24),
      extensionToolbarFrame: nil, terminalControlFrame: nil, diffControlFrame: nil,
      closeSplitControlFrame: nil)
  }

  /// Keep a constant editor origin while results stream. The top is centered
  /// for the reference five-row panel, with room to grow down to eight rows.
  static func searchAnchor(in bounds: CGRect) -> CGRect {
    let width = min(720, max(0, bounds.width - 32))
    let height = min(456, max(0, bounds.height - 32))
    let referenceHeight = min(312, height)
    let top = max(16, (bounds.height - referenceHeight) / 2)
    return CGRect(x: bounds.midX - width / 2, y: bounds.minY + top,
      width: width, height: min(height, max(0, bounds.height - top - 16)))
  }
}

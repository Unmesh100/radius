import AppKit
import QuartzCore

@MainActor
struct RadiusNativeURLBarSurfaceSnapshot {
  let target: RadiusNativeURLBarTarget
  let frameInRoot: CGRect
  let theme: RadiusNativeURLBarTheme
  let flags: RadiusNativeURLBarVisibility
  let shortcutsEnabled: Bool
  let activation: RadiusNativeOmniboxActivationView
  let actions: [RadiusNativeURLBarSurfaceView.ActionPlacement]
  let textTrailingReserve: CGFloat
}

/// Bounded to the currently ready native panes. This is a view owner only;
/// observations and semantic commands continue through the existing binding.
@MainActor
final class RadiusNativeURLBarSurfaceCoordinator {
  private var sidebarFrames: [ObjectIdentifier: CGRect] = [:]
  private var surfaces: [ObjectIdentifier: RadiusNativeURLBarSurfaceView] = [:]

  func update(root: NSView, above reference: NSView, snapshots: [RadiusNativeURLBarSurfaceSnapshot],
    floatingSidebar: Bool = false) {
    // The visible address control owns the material, not the selected tab.
    // Rebinding a tab must not tear down and reinitialize NSGlassEffectView.
    let keys = Set(snapshots.map { ObjectIdentifier($0.activation) })
    sidebarFrames.removeAll(keepingCapacity: true)
    for snapshot in snapshots {
      let key = ObjectIdentifier(snapshot.activation)
      let surface = surfaces[key] ?? RadiusNativeURLBarSurfaceView(frame: .zero)
      if surfaces[key] == nil {
        surfaces[key] = surface
        root.addSubview(surface, positioned: .above, relativeTo: reference)
      }
      if snapshot.flags.sidebar { sidebarFrames[key] = snapshot.frameInRoot }
      surface.layer?.zPosition = floatingSidebar && snapshot.flags.sidebar
        ? RadiusNativeChromeLayer.floatingSidebarControls : RadiusNativeChromeLayer.urlSurface
      surface.update(root: root, frameInRoot: snapshot.frameInRoot, target: snapshot.target,
        theme: snapshot.theme, flags: snapshot.flags, shortcutsEnabled: snapshot.shortcutsEnabled,
        activation: snapshot.activation, actions: snapshot.actions, textTrailingReserve: snapshot.textTrailingReserve)
    }
    // Reparent reused single-pane controls before retiring their old surface.
    for key in surfaces.keys.filter({ !keys.contains($0) }) { surfaces.removeValue(forKey: key)?.removeFromSuperview() }
  }
  /// Apply after layout has placed actions inside their surface, so the whole
  /// address bar follows the drawer without changing any action's local frame.
  func presentSidebar(offset: CGPoint, hidden: Bool) {
    for (target, frame) in sidebarFrames {
      guard let surface = surfaces[target] else { continue }
      surface.frame = frame.offsetBy(dx: offset.x, dy: offset.y)
      if hidden { surface.isHidden = true }
    }
  }

  func translateSidebarForSpaceCreation(_ x: CGFloat, within sidebar: NSView, interactive: Bool) {
    for target in sidebarFrames.keys {
      guard let surface = surfaces[target] else { continue }
      RadiusNativeSpaceAddressPart.translate(surface, by: x, within: sidebar)
      surface.acceptsSpaceInput = interactive
    }
  }

  var sidebarAddressParts: [RadiusNativeSpaceAddressPart] {
    sidebarFrames.keys.compactMap { key in
      guard let surface = surfaces[key], !surface.isHidden else { return nil }
      return surface.spaceAddressPart
    }.sorted { $0.view.frame.minX < $1.view.frame.minX }
  }

  func setSplitMenuTarget(_ target: RadiusNativeURLBarTarget?) {
    for surface in surfaces.values {
      surface.setSplitMenuOpen(target.map { surface.matches(tabID: $0.tabID, cellID: $0.cellID) } ?? false)
    }
  }
  func setPopoverSources(bookmark: NSView?, permission: NSView?) {
    for surface in surfaces.values { surface.setPopoverSources(bookmark: bookmark, permission: permission) }
  }
  func hide(_ target: RadiusNativeURLBarTarget) {
    for surface in surfaces.values where surface.matches(tabID: target.tabID, cellID: target.cellID) {
      surface.isHidden = true
    }
  }
  func removeAll() {
    for surface in surfaces.values { surface.removeFromSuperview() }
    surfaces.removeAll()
    sidebarFrames.removeAll()
  }
}

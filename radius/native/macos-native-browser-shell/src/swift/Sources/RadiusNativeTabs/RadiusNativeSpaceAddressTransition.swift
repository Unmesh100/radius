import AppKit
import QuartzCore

/// Only the structure of the address bar decides whether it travels. A new
/// URL, hover, theme or button enabled state can all reuse the fixed bar.
@MainActor
struct RadiusNativeSpaceAddressPart {
  let view: NSView
  let controls: [String]
  var material: RadiusNativeGlassEffectView? = nil

  /// The live bar and its detached actions have different parents. Clip each
  /// translated layer to the same sidebar edges in its parent's coordinates.
  static func translate(_ view: NSView, by x: CGFloat, within sidebar: NSView) {
    guard let layer = view.layer else { return }
    layer.transform = CATransform3DMakeTranslation(x, 0, 0)
    guard x != 0, let parent = view.superview else { layer.mask = nil; return }
    let viewport = parent.convert(sidebar.bounds, from: sidebar)
    layer.applySpaceSwipeClip(CGRect(x: viewport.minX - view.frame.minX - x, y: layer.bounds.minY,
      width: viewport.width, height: layer.bounds.height))
  }

  func matches(_ other: Self, in left: NSView, and right: NSView) -> Bool {
    controls == other.controls &&
      view.convert(view.bounds, to: left) == other.view.convert(other.view.bounds, to: right)
  }
}

/// Slide live backdrop materials underneath transparent pictures of the controls.
/// The original controls retain their input and focus ownership.
@MainActor
final class RadiusNativeSpaceAddressTransition {
  private let clip = NSView()
  private let track = RadiusNativeSpaceLayerContainer(frame: .zero)
  private var originals: [(NSView, CGFloat)] = []
  private var leftPage: NSView?
  private var rightPage: NSView?
  private var leftSlot: CGFloat = 0
  var movingLayer: CALayer? { clip.superview == nil ? nil : track.layer }

  func prepare(left: RadiusNativeSpacePageView, leftHome: NSView, slot: CGFloat,
    right: RadiusNativeSpacePageView, rightHome: NSView, in canvas: NSView, width: CGFloat) {
    if leftPage === left, rightPage === right, leftSlot == slot { return }
    reset()
    leftPage = left; rightPage = right; leftSlot = slot
    guard let lhs = left.addressBarParts?(), let rhs = right.addressBarParts?(),
      lhs.count != rhs.count || !zip(lhs, rhs).allSatisfy({ $0.matches($1, in: leftHome, and: rightHome) })
    else { return }

    let pairs = [(lhs, leftHome, CGFloat.zero), (rhs, rightHome, width)]
    let band = pairs.flatMap { parts, home, _ in parts.map { $0.view.convert($0.view.bounds, to: home) } }
      .reduce(CGRect.null) { $0.union($1) }
    guard !band.isNull, band.height > 0 else { return }
    let viewport = CGRect(x: 0, y: band.minY, width: width, height: band.height)
    clip.frame = leftHome.convert(viewport, to: canvas)
    clip.wantsLayer = true
    clip.layer?.masksToBounds = true
    clip.layer?.zPosition = 2_002
    clip.identifier = .init("radius.space.address-transition")
    clip.setAccessibilityHidden(true)
    track.frame = clip.bounds
    clip.addSubview(track)
    for (parts, home, offset) in pairs {
      let page = RadiusNativeSpaceLayerContainer(frame: track.bounds)
      track.addSubview(page)
      page.translateChildren(x: offset)
      for part in parts {
        let view = part.view
        let frame = view.convert(view.bounds, to: home).offsetBy(dx: 0, dy: -band.minY)
        if let source = part.material, !source.isHidden {
          let glass = RadiusNativeGlassEffectView.addressBarMaterial()
          glass.appearance = source.effectiveAppearance
          glass.frame = source.convert(source.bounds, to: home).offsetBy(dx: 0, dy: -band.minY)
          page.addSubview(glass)
        }
        guard let image = foregroundImage(of: part) else { reset(); return }
        let picture = NSImageView(frame: frame)
        picture.image = image
        picture.imageScaling = .scaleAxesIndependently
        page.addSubview(picture)
        originals.append((view, view.alphaValue))
      }
    }
    canvas.addSubview(clip, positioned: .above, relativeTo: nil)
    for (view, _) in originals { view.alphaValue = 0 }
  }

  private func foregroundImage(of part: RadiusNativeSpaceAddressPart) -> NSImage? {
    let view = part.view
    let hidden = part.material?.isHidden ?? false
    part.material?.isHidden = true
    defer { part.material?.isHidden = hidden }
    guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
    view.cacheDisplay(in: view.bounds, to: bitmap)
    guard let image = bitmap.cgImage else { return nil }
    return NSImage(cgImage: image, size: view.bounds.size)
  }

  func translation(at position: CGFloat, width: CGFloat) -> CGFloat { (leftSlot - position) * width }

  func present(at position: CGFloat, width: CGFloat) {
    guard movingLayer != nil else { return }
    track.translateChildren(x: translation(at: position, width: width))
  }

  func reset() {
    for (view, opacity) in originals { view.alphaValue = opacity }
    originals.removeAll()
    leftPage = nil; rightPage = nil
    track.layer?.removeAllAnimations()
    track.subviews.forEach { $0.removeFromSuperview() }
    track.removeFromSuperview()
    clip.removeFromSuperview()
  }
}

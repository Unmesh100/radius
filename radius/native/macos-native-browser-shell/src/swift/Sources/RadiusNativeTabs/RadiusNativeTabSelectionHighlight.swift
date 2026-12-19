import AppKit
import QuartzCore

/// One selection rectangle in sidebar coordinates. Pinned tiles and scrolling
/// rows have different clip spaces, so two complementary projections paint the
/// selected row. Selection changes snap directly to the new frame.
@MainActor
final class RadiusNativeTabSelectionHighlight {
  private final class ClipView: NSView {
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func isAccessibilityElement() -> Bool { false }
  }

  private weak var sidebar: NSView?
  private weak var document: NSView?
  private weak var scrollView: NSScrollView?
  private let pinnedClip = ClipView()
  let pinnedSurface = RadiusNativeTabSelectionSurface()
  let documentSurface = RadiusNativeTabSelectionSurface()
  private(set) var selectedID: String?
  private(set) var frame: CGRect = .zero
  private var pinned = false
  private(set) var cornerRadius: CGFloat = 0
  private var dark = false
  private var appearance = RadiusNativeTabAppearance.radiusDefaults
  var onPresentationChanged: (() -> Void)?

  init() {
    pinnedClip.wantsLayer = true
    pinnedClip.clipsToBounds = true
    pinnedClip.layer?.masksToBounds = true
    pinnedClip.layer?.zPosition = 0.5
    documentSurface.layer?.zPosition = 0.5
    pinnedSurface.identifier = .init("radius.tab.selection-glide.pinned")
    documentSurface.identifier = .init("radius.tab.selection-glide.document")
    pinnedClip.addSubview(pinnedSurface)
    clear()
  }

  func attach(sidebar: NSView, document: NSView, scrollView: NSScrollView) {
    self.sidebar = sidebar; self.document = document; self.scrollView = scrollView
    sidebar.addSubview(pinnedClip)
    document.addSubview(documentSurface)
  }

  func select(id: String, frame nextFrame: CGRect, pinned: Bool, cornerRadius: CGFloat,
    dark: Bool, appearance: RadiusNativeTabAppearance) {
    selectedID = id
    self.pinned = pinned
    self.cornerRadius = cornerRadius
    self.dark = dark
    self.appearance = appearance
    track(frame: nextFrame)
  }

  func track(frame nextFrame: CGRect) {
    guard selectedID != nil else { return }
    frame = nextFrame
    paint()
  }

  private func paint() {
    guard let sidebar, let document, let scrollView, selectedID != nil else { return }
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    // The scroll view supplies the other half of this clip. An offscreen normal
    // selection must never leak into the pinned tiles or sidebar header.
    pinnedClip.frame = CGRect(x: 0, y: 0, width: sidebar.bounds.width,
      height: scrollView.convert(scrollView.bounds, to: sidebar).minY)
    pinnedSurface.frame = pinnedClip.convert(frame, from: sidebar)
    documentSurface.frame = document.convert(frame, from: sidebar)
    pinnedClip.isHidden = !pinned
    documentSurface.isHidden = pinned
    for surface in [pinnedSurface, documentSurface] {
      surface.configure(selected: true, dark: dark, cornerRadius: cornerRadius, appearance: appearance,
        style: .selectedTab)
      surface.layoutSubtreeIfNeeded()
    }
    onPresentationChanged?()
  }

  func clear() {
    selectedID = nil
    pinnedClip.isHidden = true; documentSurface.isHidden = true
    onPresentationChanged?()
  }

  func detach() {
    clear()
    pinnedClip.removeFromSuperview(); documentSurface.removeFromSuperview()
    sidebar = nil; document = nil; scrollView = nil
  }
}

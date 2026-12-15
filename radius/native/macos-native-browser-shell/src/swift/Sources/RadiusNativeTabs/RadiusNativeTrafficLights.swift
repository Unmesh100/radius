import AppKit
import ObjectiveC

/// Position the real window buttons without changing AppKit's titlebar hierarchy.
/// Electron resolves its titlebar as button.superview.superview and resizes that
/// view on redraw. Reparenting a button into our chrome makes it resize the page.
@MainActor
final class RadiusNativeTrafficLights: NSObject {
  private static var associationKey: UInt8 = 0
  @MainActor
  private final class Original {
    let index: Int
    let button: NSButton
    weak var parent: NSView?
    let frame: CGRect
    init(_ button: NSButton, index: Int) {
      self.index = index
      self.button = button
      parent = button.superview
      frame = button.frame
    }
  }
  private weak var window: NSWindow?
  private var originals: [Original] = []
  private weak var presentingRoot: NSView?
  private weak var titlebar: NSView?
  private weak var titlebarContainer: NSView?
  private var originalTitlebarHeight: CGFloat = 0
  private var originalContainerHeight: CGFloat = 0
  private var offset: CGPoint = .zero
  private var visible = true
  private var applying = false
  private var repairScheduled = false
  private var observedViews: [GeometryObservation] = []

  @MainActor
  private final class GeometryObservation {
    weak var view: NSView?
    let postedFrames: Bool
    let postedBounds: Bool
    init(_ view: NSView) {
      self.view = view
      postedFrames = view.postsFrameChangedNotifications
      postedBounds = view.postsBoundsChangedNotifications
      view.postsFrameChangedNotifications = true
      view.postsBoundsChangedNotifications = true
    }
    func restore() {
      view?.postsFrameChangedNotifications = postedFrames
      view?.postsBoundsChangedNotifications = postedBounds
    }
  }

  static func forWindow(_ window: NSWindow) -> RadiusNativeTrafficLights {
    if let existing = objc_getAssociatedObject(window, &associationKey) as? RadiusNativeTrafficLights { return existing }
    let owner = RadiusNativeTrafficLights(window: window)
    objc_setAssociatedObject(window, &associationKey, owner, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return owner
  }

  init(window: NSWindow) {
    self.window = window
    super.init()
    refreshWindowButtons()
    // AppKit's sharing indicator can rebuild or lay out the titlebar without
    // resizing the window or producing a new Radius shell state.
    NotificationCenter.default.addObserver(self, selector: #selector(windowDidUpdate),
      name: NSWindow.didUpdateNotification, object: window)
  }

  deinit { NotificationCenter.default.removeObserver(self) }

  func present(in root: NSView, horizontalOffset: CGFloat, verticalOffset: CGFloat = 0, visible: Bool) {
    presentingRoot = root
    offset = CGPoint(x: horizontalOffset, y: verticalOffset)
    self.visible = visible
    applyPresentation()
  }

  private func applyPresentation() {
    guard !applying, let root = presentingRoot, root.window === window else { return }
    applying = true
    defer { applying = false }
    refreshWindowButtons()
    observeGeometry(in: root)
    // macOS 26 can reset titlebar geometry when visibility changes. Apply it
    // before positioning, then keep enough titlebar height for the sidebar controls.
    for original in originals where original.button.isHidden != !visible { original.button.isHidden = !visible }
    // Preserve any extra space AppKit needs for a sharing/accessory indicator.
    // Only enforce our minimum, including after AppKit removes that accessory.
    // Electron can also put the buttons directly in its window frame, without
    // separate titlebar views. Position those buttons too, but never resize
    // the frame/content ancestor as if it were a 52pt titlebar.
    if let titlebarContainer {
      resizeAtTop(titlebarContainer, height: max(max(originalContainerHeight, 52), titlebarContainer.frame.height))
    }
    if let titlebar {
      resizeAtTop(titlebar, height: max(max(originalTitlebarHeight, 52), titlebar.frame.height))
    }
    for original in originals {
      guard let parent = original.parent, original.button.superview === parent else { continue }
      let frame = CGRect(x: offset.x + 16 + CGFloat(original.index) * 23,
        y: offset.y + RadiusNativeSidebarBrowserGeometry.navigationCenterY - original.frame.height / 2,
        width: original.frame.width, height: original.frame.height)
      let target = parent.convert(frame, from: root)
      if original.button.frame != target { original.button.frame = target }
    }
  }

  func restore(from root: NSView) {
    guard presentingRoot === root else { return }
    // Revoke ownership before restoring AppKit geometry so notifications and
    // an already queued repair cannot pull fullscreen/detached controls back.
    presentingRoot = nil
    stopObservingGeometry()
    refreshWindowButtons()
    if let titlebarContainer { resizeAtTop(titlebarContainer, height: originalContainerHeight) }
    if let titlebar { resizeAtTop(titlebar, height: originalTitlebarHeight) }
    for original in originals where original.button.superview === original.parent {
      original.button.frame = original.frame
    }
  }

  @objc private func windowDidUpdate() {
    applyPresentation()
  }

  @objc private func geometryDidChange() {
    guard !applying, presentingRoot != nil, !repairScheduled else { return }
    repairScheduled = true
    // Wait until the current AppKit layout has finished rather than fighting
    // it midway through positioning the native sharing/titlebar controls.
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.repairScheduled = false
      self.applyPresentation()
    }
  }

  private func observeGeometry(in root: NSView) {
    var seen = Set<ObjectIdentifier>()
    let views = ([root, titlebar, titlebarContainer].compactMap { $0 }
      + originals.compactMap(\.parent) + originals.map(\.button))
      .filter { seen.insert(ObjectIdentifier($0)).inserted }
    guard views.map(ObjectIdentifier.init) != observedViews.compactMap({ $0.view.map(ObjectIdentifier.init) }) else { return }
    stopObservingGeometry()
    for view in views {
      observedViews.append(GeometryObservation(view))
      for name in [NSView.frameDidChangeNotification, NSView.boundsDidChangeNotification] {
        NotificationCenter.default.addObserver(self, selector: #selector(geometryDidChange), name: name, object: view)
      }
    }
  }

  private func stopObservingGeometry() {
    for observation in observedViews {
      if let view = observation.view {
        for name in [NSView.frameDidChangeNotification, NSView.boundsDidChangeNotification] {
          NotificationCenter.default.removeObserver(self, name: name, object: view)
        }
      }
      observation.restore()
    }
    observedViews.removeAll()
  }

  private func refreshWindowButtons() {
    guard let window else { return }
    // AppKit can replace buttons or rebuild their parents during window-style
    // changes. Keep unchanged baselines so our own 52pt layout is never saved as
    // the system geometry, but capture fresh geometry for replacement views.
    let current = RadiusNativeWindowChromePolicy.trafficLightButtonTypes.enumerated().compactMap { index, type -> Original? in
      guard let button = window.standardWindowButton(type), let parent = button.superview else { return nil }
      if let original = originals.first(where: {
        $0.index == index && $0.button === button && $0.parent === parent
      }) { return original }
      return Original(button, index: index)
    }
    // Identify titlebar-only ancestors structurally, not by private AppKit or
    // Chromium class names. A parent containing the browser content is the
    // window frame, not a titlebar we may resize or restore.
    func titlebarOnly(_ view: NSView?) -> NSView? {
      guard let view, let content = window.contentView,
        view !== content, !content.isDescendant(of: view) else { return nil }
      return view
    }
    let parent = titlebarOnly(current.first?.parent)
    let container = titlebarOnly(parent?.superview)
    if titlebarContainer !== container {
      if let titlebarContainer { resizeAtTop(titlebarContainer, height: originalContainerHeight) }
      titlebarContainer = container
      originalContainerHeight = container?.frame.height ?? 0
    }
    if titlebar !== parent {
      if let titlebar { resizeAtTop(titlebar, height: originalTitlebarHeight) }
      titlebar = parent
      originalTitlebarHeight = parent?.frame.height ?? 0
    }
    originals = current
  }

  private func resizeAtTop(_ view: NSView, height: CGFloat) {
    var frame = view.frame
    if view.superview?.isFlipped != true { frame.origin.y = frame.maxY - height }
    frame.size.height = height
    if view.frame != frame { view.frame = frame }
  }
}

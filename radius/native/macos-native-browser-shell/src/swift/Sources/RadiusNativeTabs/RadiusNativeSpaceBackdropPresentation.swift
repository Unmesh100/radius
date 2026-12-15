import AppKit
import QuartzCore
import CoreImage

struct RadiusNativeSpaceBackdropAppearance: Equatable {
  let theme: RadiusNativeWindowGlassTheme
  let look: RadiusNativeSpaceLook?
  let dark: Bool
}

struct RadiusNativeSpaceBackdropSample: Equatable {
  let appearance: RadiusNativeSpaceBackdropAppearance
  let weight: CGFloat
}

/// A worker-owned bitmap uses immutable paint inputs and a thread-local AppKit
/// graphics context. No view, window, or layer crosses the queue boundary.
private struct RadiusNativeSpaceBackdropArtwork: @unchecked Sendable {
  let size: CGSize
  let scale: CGFloat
  let artwork: RadiusNativeSpaceArtwork?
  let gradient: NSGradient?

  @MainActor init(_ appearance: RadiusNativeSpaceBackdropAppearance, size: CGSize, scale: CGFloat,
    active: Bool, reduceTransparency: Bool, increaseContrast: Bool) {
    self.size = size; self.scale = scale
    if let look = appearance.look {
      artwork = .init(look: look, dark: appearance.dark,
        reduceTransparency: reduceTransparency, increaseContrast: increaseContrast, scale: scale)
      gradient = nil
    } else {
      artwork = nil
      let paint = appearance.theme.paint(dark: appearance.dark, active: active,
        reduceTransparency: reduceTransparency, increaseContrast: increaseContrast)
      gradient = NSGradient(colors: paint.tintStops.map { NSColor(cgColor: $0.chromeCGColor)! })
    }
  }

  func render() -> CGImage? {
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: Int(ceil(size.width * scale)), pixelsHigh: Int(ceil(size.height * scale)),
      bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
    bitmap.size = size
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    let cg = context.cgContext
    cg.scaleBy(x: scale, y: scale)
    cg.translateBy(x: 0, y: size.height); cg.scaleBy(x: 1, y: -1)
    NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: true)
    let rect = CGRect(origin: .zero, size: size)
    if let artwork { artwork.draw(in: rect, context: cg) }
    else { gradient?.draw(in: rect, angle: 90) }
    return bitmap.cgImage
  }
}

/// Blend cached artwork above the existing live material/exclusion mask. Cold
/// endpoints prepare off-thread; the live theme remains until both are ready.
/// No bitmap drawing or waiting is allowed in the gesture's layer-update path.
@MainActor
final class RadiusNativeSpaceBackdropPresentationView: NSView {
  var onReadinessChanged: (() -> Void)?
  private(set) var isReady = false
  var samples: [RadiusNativeSpaceBackdropSample] = [] {
    didSet {
      guard samples != oldValue else { return }
      updateLayer()
      needsDisplay = true
    }
  }
  // Immutable value snapshots may cross the worker boundary with their result.
  private final class PaintKey: NSObject, @unchecked Sendable {
    let appearance: RadiusNativeSpaceBackdropAppearance
    let size: CGSize
    let scale: CGFloat
    let active: Bool
    let reduceTransparency: Bool
    let increaseContrast: Bool
    init(_ appearance: RadiusNativeSpaceBackdropAppearance, size: CGSize, scale: CGFloat,
      active: Bool, reduceTransparency: Bool, increaseContrast: Bool) {
      self.appearance = appearance; self.size = size; self.scale = scale
      self.active = active; self.reduceTransparency = reduceTransparency; self.increaseContrast = increaseContrast
    }
    override var hash: Int {
      var h = Hasher(); h.combine(size.width); h.combine(size.height); h.combine(scale)
      h.combine(appearance.dark); h.combine(appearance.look?.colors.first?.hex)
      h.combine(active); h.combine(reduceTransparency); h.combine(increaseContrast)
      return h.finalize()
    }
    override func isEqual(_ object: Any?) -> Bool {
      guard let other = object as? PaintKey else { return false }
      return appearance == other.appearance && size == other.size && scale == other.scale
        && active == other.active && reduceTransparency == other.reduceTransparency && increaseContrast == other.increaseContrast
    }
    @MainActor var artwork: RadiusNativeSpaceBackdropArtwork {
      .init(appearance, size: size, scale: scale, active: active,
        reduceTransparency: reduceTransparency, increaseContrast: increaseContrast)
    }
  }

  // NSCache is thread-safe; the request registry and callbacks remain isolated
  // to MainActor. Workers only hold a weak reference for delivery back to main.
  @MainActor private final class PaintCache: NSCache<PaintKey, NSImage>, @unchecked Sendable {
    struct Pending {
      let operation: BlockOperation
      let author: ObjectIdentifier
      var observers: [ObjectIdentifier: (CGImage?, Bool) -> Void]
    }
    private var pending: [PaintKey: Pending] = [:]
    private static let queue: OperationQueue = {
      let queue = OperationQueue()
      queue.name = "radius.space-artwork"
      queue.maxConcurrentOperationCount = 1
      queue.qualityOfService = .userInitiated
      return queue
    }()
    override init() { super.init(); totalCostLimit = 64 * 1024 * 1024; countLimit = 12 }

    func retainRequests(for owner: ObjectIdentifier, keys: Set<PaintKey>) {
      for key in Array(pending.keys) where !keys.contains(key) {
        pending[key]?.observers.removeValue(forKey: owner)
        if pending[key]?.observers.isEmpty == true {
          pending.removeValue(forKey: key)?.operation.cancel()
        }
      }
    }

    func request(_ key: PaintKey, owner: ObjectIdentifier, completion: @escaping (CGImage?, Bool) -> Void) {
      guard object(forKey: key) == nil else { return }
      if pending[key] != nil { pending[key]?.observers[owner] = completion; return }
      let artwork = key.artwork
      let operation = BlockOperation()
      operation.addExecutionBlock { [weak self, weak operation] in
        guard let operation, !operation.isCancelled else { return }
        let image = autoreleasepool { artwork.render() }
        guard !operation.isCancelled else { return }
        DispatchQueue.main.async { [weak self] in
          guard let self, let request = self.pending[key], request.operation === operation else { return }
          self.pending.removeValue(forKey: key)
          if let image { self.insert(image, for: key) }
          for (observer, completion) in request.observers { completion(image, observer == request.author) }
        }
      }
      pending[key] = .init(operation: operation, author: owner, observers: [owner: completion])
      Self.queue.addOperation(operation)
    }

    @discardableResult func insert(_ image: CGImage, for key: PaintKey) -> NSImage {
      let rendered = NSImage(cgImage: image, size: key.size)
      setObject(rendered, forKey: key, cost: image.bytesPerRow * image.height)
      return rendered
    }
  }
  private static let windowCaches = NSMapTable<NSWindow, PaintCache>.weakToStrongObjects()
  private let detachedCache = PaintCache()
  private weak var requestCache: PaintCache?
  private var paintCache: PaintCache {
    guard let window else { return detachedCache }
    if let cache = Self.windowCaches.object(forKey: window) { return cache }
    let cache = PaintCache(); Self.windowCaches.setObject(cache, forKey: window); return cache
  }
  private var endpointLayers: [CALayer] = []
  // Only the displayed pair pins textures outside the bounded shared cache.
  private var endpointImages: [PaintKey: CGImage] = [:]
  private(set) var preparedAppearances: [RadiusNativeSpaceBackdropAppearance] = []
  private var preparedKeys: [PaintKey] = []
  private var failedKeys: Set<PaintKey> = []
  private var active = false
  private var reduceTransparency = false
  private var increaseContrast = false
  private(set) var rasterizationCount = 0
  private(set) var synchronousRasterizationCount = 0
  var hasPreparedArtwork: Bool {
    !preparedKeys.isEmpty && preparedKeys.allSatisfy { paintCache.object(forKey: $0) != nil }
  }
  override var wantsUpdateLayer: Bool { true }
  override var isFlipped: Bool { true }
  override var allowsVibrancy: Bool { false }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    setAccessibilityHidden(true)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  private func key(for appearance: RadiusNativeSpaceBackdropAppearance) -> PaintKey {
    .init(appearance, size: bounds.size, scale: window?.backingScaleFactor ?? 2, active: active,
      reduceTransparency: reduceTransparency, increaseContrast: increaseContrast)
  }

  func prepare(_ appearances: [RadiusNativeSpaceBackdropAppearance]) {
    guard preparedAppearances != appearances else { return }
    preparedAppearances = appearances
    updateLayer()
  }

  func updateEnvironment(active: Bool, reduceTransparency: Bool, increaseContrast: Bool) {
    guard self.active != active || self.reduceTransparency != reduceTransparency
      || self.increaseContrast != increaseContrast else { return }
    self.active = active; self.reduceTransparency = reduceTransparency; self.increaseContrast = increaseContrast
    updateLayer(); needsDisplay = true
  }

  /// Synchronous rendering is reserved for export/reference pixel tests.
  /// Live presentation exclusively uses request() and already prepared images.
  func image(for appearance: RadiusNativeSpaceBackdropAppearance) -> NSImage? {
    guard !bounds.isEmpty else { return nil }
    let key = key(for: appearance), cache = paintCache
    if let image = cache.object(forKey: key) { return image }
    guard let image = key.artwork.render() else { return nil }
    let rendered = cache.insert(image, for: key)
    rasterizationCount += 1; synchronousRasterizationCount += 1
    return rendered
  }

  override func layout() { super.layout(); updateLayer() }
  override func setFrameSize(_ newSize: NSSize) { super.setFrameSize(newSize); updateLayer() }
  override func viewDidChangeBackingProperties() { super.viewDidChangeBackingProperties(); updateLayer() }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    requestCache?.retainRequests(for: ObjectIdentifier(self), keys: [])
    requestCache = nil; preparedKeys = []; endpointImages = [:]
    updateLayer()
  }

  func landingLayers(toward destination: RadiusNativeSpaceBackdropAppearance) -> [(CALayer, CGFloat)] {
    let paints = samples.filter { $0.weight > 0 }
    // Identical endpoints already paint a constant sum. Only crossfade when
    // exactly one of the prepared layers owns the destination appearance.
    guard isReady, paints.count == 2, paints.filter({ $0.appearance == destination }).count == 1 else { return [] }
    return zip(endpointLayers, paints).map { layer, sample in
      (layer, sample.appearance == destination ? 1 : 0)
    }
  }

  override func updateLayer() {
    guard let layer else { return }
    let cache = paintCache, owner = ObjectIdentifier(self)
    if requestCache !== cache {
      requestCache?.retainRequests(for: owner, keys: [])
      requestCache = cache
    }
    let paints = bounds.isEmpty ? [] : samples.filter { $0.weight > 0 }
    let keys = paints.map { key(for: $0.appearance) }
    let prewarm = bounds.isEmpty ? [] : preparedAppearances.map { key(for: $0) }
    let wanted = Set(keys + prewarm)
    cache.retainRequests(for: owner, keys: wanted)
    failedKeys.formIntersection(wanted)
    endpointImages = endpointImages.filter { keys.contains($0.key) }
    func request(_ key: PaintKey) {
      guard !failedKeys.contains(key) else { return }
      cache.request(key, owner: owner) { [weak self, weak cache] image, authored in
        guard let self, let cache, self.requestCache === cache else { return }
        if authored { self.rasterizationCount += 1 }
        if image == nil { self.failedKeys.insert(key) }
        // Recompute from current samples: late work cannot revive a cancelled
        // gesture, old theme, resized backing store, or reversed destination.
        if self.samples.contains(where: { self.key(for: $0.appearance) == key }) {
          // NSCache may immediately evict an oversized Retina texture. Deliver
          // the finished image directly to the active pair instead of retrying.
          if let image { self.endpointImages[key] = image }
          self.updateLayer(); self.needsDisplay = true
        }
      }
    }
    if prewarm != preparedKeys {
      preparedKeys = prewarm
      for key in prewarm { request(key) }
    }
    for key in keys where endpointImages[key] == nil {
      if let image = cache.object(forKey: key)?.cgImage(forProposedRect: nil, context: nil, hints: nil) {
        endpointImages[key] = image
      } else { request(key) }
    }
    let ready = !keys.isEmpty && keys.allSatisfy { endpointImages[$0] != nil }
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    if ready {
      // Isolate additive blending from the live glass beneath the artwork.
      layer.shouldRasterize = true; layer.rasterizationScale = window?.backingScaleFactor ?? 2
      while endpointLayers.count < paints.count {
        let endpoint = CALayer()
        endpoint.compositingFilter = CIFilter(name: "CIAdditionCompositing")
        layer.addSublayer(endpoint); endpointLayers.append(endpoint)
      }
    }
    for (index, endpoint) in endpointLayers.enumerated() {
      guard ready, index < paints.count else { endpoint.isHidden = true; endpoint.contents = nil; continue }
      endpoint.isHidden = false; endpoint.frame = bounds; endpoint.contentsScale = keys[index].scale
      endpoint.contents = endpointImages[keys[index]]
      endpoint.opacity = Float(paints[index].weight)
    }
    if isReady != ready { isReady = ready; onReadinessChanged?() }
  }

  // Reference renderer for export/pixel tests. Onscreen AppKit uses updateLayer.
  override func draw(_ dirtyRect: NSRect) {
    NSColor.clear.setFill(); dirtyRect.fill(using: .copy)
    for sample in samples where sample.weight > 0 {
      image(for: sample.appearance)?.draw(in: bounds, from: .zero,
        operation: .plusLighter, fraction: sample.weight, respectFlipped: true, hints: nil)
    }
  }
}

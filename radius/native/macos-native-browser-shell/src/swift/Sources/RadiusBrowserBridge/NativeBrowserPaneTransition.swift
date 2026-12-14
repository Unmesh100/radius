import CElectronNativeBrowser
import Foundation
import CoreGraphics

public struct NativeBrowserPaneTransitionFrame: Sendable {
  public let pane: NativeBrowserPaneFrame
  public let opacity: Double
  public let contentSize: CGSize
  public let nativeContentImage: CGImage?
  public let trailingActionsWidth: Double
  public init(pane: NativeBrowserPaneFrame, opacity: Double, contentSize: CGSize,
    nativeContentImage: CGImage? = nil, trailingActionsWidth: Double = 0) {
    self.pane = pane; self.opacity = opacity; self.contentSize = contentSize
    self.nativeContentImage = nativeContentImage
    self.trailingActionsWidth = trailingActionsWidth
  }
  var valid: Bool {
    let r = pane.frame
    return pane.tabID > 0 && r.minX.isFinite && r.minY.isFinite && r.width.isFinite && r.height.isFinite &&
      abs(r.minX) <= 32768 && abs(r.minY) <= 32768 && (1...32768).contains(r.width) &&
      (1...32768).contains(r.height) && opacity.isFinite && (0...1).contains(opacity) &&
      contentSize.width.isFinite && contentSize.height.isFinite &&
      (1...32768).contains(contentSize.width) && (1...32768).contains(contentSize.height) &&
      trailingActionsWidth.isFinite && (0...contentSize.width).contains(trailingActionsWidth)
  }
}

@MainActor private final class PaneTransitionLifetime {
  var active = false
  let cleanup: () -> Void
  init(_ cleanup: @escaping () -> Void) { self.cleanup = cleanup }
  func cancel() { guard active else { return }; active = false; cleanup() }
}

/// Presentation only. A split is committed by the browser before this lease is
/// prepared; the normal viewport owner still applies final geometry once.
@MainActor public final class NativeBrowserPaneTransition {
  private let client: NativeBrowserClient
  private let id: UInt64
  private var snapshot: NativeBrowserSnapshot
  private let lifetime: PaneTransitionLifetime
  private nonisolated let cleanup: @MainActor @Sendable () -> Void
  private var ids = Set<Int32>()
  private var values: [ElectronNativeBrowserPaneTransitionFrameV1] = []
  public private(set) var active = true

  public init(client: NativeBrowserClient, frames: [NativeBrowserPaneTransitionFrame],
              expecting snapshot: NativeBrowserSnapshot) throws {
    self.client = client; self.snapshot = snapshot
    id = try client.allocateViewportCommandID(expecting: snapshot, viewportOwner: client.viewportClientIdentity)
    let leaseID = id
    lifetime = PaneTransitionLifetime {
      _ = try? client.withPaneTransitionAPI { api, host in
        var command = ElectronNativeBrowserPaneTransitionV1(session_id: leaseID,
          expected_model_revision: 0, expected_layout_revision: 0, phase: 2, count: 0, frames: nil)
        return api.present_pane_transition!(host, &command)
      }
    }
    let lifetime = self.lifetime
    cleanup = { lifetime.cancel() }
    _ = try present(frames, phase: 0)
    lifetime.active = true
    ids = Set(frames.map { $0.pane.tabID })
  }
  nonisolated deinit {
    let cleanup = cleanup
    if Thread.isMainThread { MainActor.assumeIsolated { cleanup() } }
    else { Task { @MainActor in cleanup() } }
  }
  public func retarget(_ frames: [NativeBrowserPaneTransitionFrame], expecting next: NativeBrowserSnapshot) throws {
    guard ids.isSubset(of: Set(frames.map { $0.pane.tabID })) else { throw NativeBrowserClientError.invalidABI }
    // Validate client identity, not just caller-supplied revision numbers.
    _ = try client.allocateViewportCommandID(expecting: next, viewportOwner: client.viewportClientIdentity)
    snapshot = next
    _ = try present(frames, phase: 0)
    ids = Set(frames.map { $0.pane.tabID })
  }
  public func update(_ frames: [NativeBrowserPaneTransitionFrame]) throws { _ = try present(frames, phase: 1) }
  public func isReady(_ frames: [NativeBrowserPaneTransitionFrame]) throws -> Bool { try present(frames, phase: 4) }
  /// Prepare the destination's child + parent frames while retaining the old
  /// pose. Native chrome must be committed only after this returns true.
  public func prepareFinish(_ frames: [NativeBrowserPaneTransitionFrame]) throws -> Bool { try present(frames, phase: 5) }
  public func finish(_ frames: [NativeBrowserPaneTransitionFrame]) throws -> Bool {
    if try present(frames, phase: 3) { active = false; lifetime.active = false; return true }
    return false
  }
  public func cancel() { lifetime.cancel(); active = false }

  private func present(_ frames: [NativeBrowserPaneTransitionFrame], phase: UInt32) throws -> Bool {
    guard active, (1...16).contains(frames.count), frames.allSatisfy(\.valid),
      Set(frames.map { $0.pane.tabID }).count == frames.count,
      phase == 0 || Set(frames.map { $0.pane.tabID }) == ids else { throw NativeBrowserClientError.invalidABI }
    defer { withExtendedLifetime(frames) {} }
    values.removeAll(keepingCapacity: true)
    for value in frames {
      let pane = value.pane, r = pane.frame, c = pane.chrome
      values.append(.init(frame: .init(web_contents_id: pane.tabID, x: r.minX, y: r.minY,
        width: r.width, height: r.height,
        title_image: c.map { UnsafeRawPointer(Unmanaged.passUnretained($0.titleImage).toOpaque()) },
        image_scale: c?.imageScale ?? 1, header_height: c?.headerHeight ?? 0,
        corner_radius: c?.cornerRadius ?? 12, border_width: 0,
        background_argb: c?.backgroundARGB ?? 0xff202022, border_argb: 0, highlight_argb: 0),
        opacity: value.opacity, content_width: value.contentSize.width, content_height: value.contentSize.height,
        native_content_image: value.nativeContentImage.map { UnsafeRawPointer(Unmanaged.passUnretained($0).toOpaque()) },
        trailing_actions_width: value.trailingActionsWidth))
    }
    return try client.withPaneTransitionAPI { api, host in
      if phase == 5 && api.capabilities & UInt64(ELECTRON_NATIVE_BROWSER_CAP_PANE_RESIZE_HANDOFF) == 0 {
        throw NativeBrowserClientError.missingCapability
      }
      return try values.withUnsafeBufferPointer { buffer in
        var command = ElectronNativeBrowserPaneTransitionV1(session_id: id,
          expected_model_revision: snapshot.modelRevision, expected_layout_revision: snapshot.layoutRevision,
          phase: phase, count: UInt32(buffer.count), frames: buffer.baseAddress)
        let status = api.present_pane_transition!(host, &command)
        if (phase == 3 || phase == 4 || phase == 5) && status == UInt32(ELECTRON_NATIVE_BROWSER_BUSY) { return false }
        guard status == UInt32(ELECTRON_NATIVE_BROWSER_OK) else { throw NativeBrowserFailure(status) }
        return true
      }
    }
  }
}

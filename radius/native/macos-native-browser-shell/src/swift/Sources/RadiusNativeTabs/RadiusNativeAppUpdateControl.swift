import AppKit

public enum RadiusNativeAppUpdateAction: String, Codable, Sendable {
  case downloadUpdate = "download-update"
  case installUpdate = "install-update"
}

struct RadiusNativeAppUpdatePresentation: Codable, Equatable, Sendable {
  var visible = false
  var enabled = false
  var label = "Update"
  var tooltip = "Update Radius"
  var action: RadiusNativeAppUpdateAction = .downloadUpdate
}

/// Fixed sidebar footer control; update policy and installation stay in main.
@MainActor
final class RadiusNativeAppUpdateControl: NSView {
  var onUpdate: ((RadiusNativeAppUpdateAction) -> Void)?
  private let control = RadiusNativeUpdateControlView(frame: .zero)
  var button: RadiusNativeSidebarActionButton { control.button }
  private var presentation = RadiusNativeAppUpdatePresentation()
  private struct Paint: Equatable {
    let presentation: RadiusNativeAppUpdatePresentation
    let dark: Bool
    let pending: Bool
  }
  private var lastPaint: Paint?

  override var isFlipped: Bool { true }

  override init(frame: NSRect) {
    super.init(frame: frame)
    button.setAccessibilityIdentifier("radius.native-shell.app-update")
    control.onActivate = { [weak self] in self?.performUpdate() }
    addSubview(control)
    isHidden = true
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func update(_ presentation: RadiusNativeAppUpdatePresentation, dark: Bool, pending: Bool = false) {
    let paint = Paint(presentation: presentation, dark: dark, pending: pending)
    guard paint != lastPaint else { return }
    lastPaint = paint
    self.presentation = presentation
    isHidden = !presentation.visible
    control.update(presentation: .init(visible: presentation.visible,
      busy: pending || presentation.label == "Updating…", label: presentation.label, tooltip: presentation.tooltip), dark: dark)
    button.isEnabled = presentation.visible && presentation.enabled && !pending
    button.toolTip = presentation.tooltip
    button.setAccessibilityLabel(presentation.action == .installUpdate ? "Restart Radius to update" : "Update Radius")
    button.setAccessibilityHelp(presentation.tooltip)
    needsLayout = true
    layoutSubtreeIfNeeded()
  }

  override func layout() {
    super.layout()
    control.frame = bounds
    control.layoutSubtreeIfNeeded()
  }

  private func performUpdate() {
    guard presentation.visible, presentation.enabled, button.isEnabled else { return }
    button.isEnabled = false
    // A rejected/finished request may republish identical data. Let that
    // authoritative update restore availability after our local click guard.
    lastPaint = nil
    onUpdate?(presentation.action)
  }
}

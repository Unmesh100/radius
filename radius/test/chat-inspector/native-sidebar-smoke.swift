// Runs the shipping sidebar controller and real tab row views with fixture metadata.
// No mock drawing, user profile, model request, or global pointer input.
import AppKit
import Darwin
@testable import RadiusNativeTabs

try MainActor.assumeIsolated {
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let env = ProcessInfo.processInfo.environment
let output = URL(fileURLWithPath: env["INSPECTOR_SMOKE_OUTPUT"]!)
try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
let displayID = UInt32(env["CODEX_VIRTUAL_DISPLAY_ID"]!)!
let display = NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID }!
let window = NSWindow(contentRect: .init(x: display.frame.minX + 60, y: display.frame.minY + 60, width: 1000, height: 640),
  styleMask: [.borderless], backing: .buffered, defer: false)
window.isReleasedWhenClosed = false
let canvas = window.contentView!
let source = NSView(frame: canvas.bounds)
canvas.addSubview(source)
let suite = "radius.inspector.evidence.\(ProcessInfo.processInfo.processIdentifier)"
let defaults = UserDefaults(suiteName: suite)!
defer { defaults.removePersistentDomain(forName: suite) }
var intents: [[String: Any]] = []
let examples: [(String, String?, Bool)] = [
  ("Chat inspector", "ready", true),
  ("Fix keyboard navigation", "pending", true),
  ("Repair failing checks", "failed", true),
  ("Sidebar polish", "merged", true),
  ("Draft refactor", "draft", true),
  ("Review requested", "blocked", true),
  ("Local worktree", nil, true),
  ("Plain conversation", nil, false),
]
func state(dark: Bool = false, firstStatus: String = "ready", revision: Int = 1) -> RadiusNativeBrowserShellState {
  let tabs = examples.enumerated().map { index, entry in
    RadiusNativeTab(tabId: index + 1, title: entry.0, url: "radius://chat/evidence-\(index)",
      active: index == 0, chatIndicators: .init(worktree: entry.2,
        pullRequest: index == 0 ? firstStatus : entry.1, pullRequestCount: entry.1 == nil ? 0 : 1,
        tooltip: entry.0 + " · " + (index == 0 ? firstStatus : entry.1 ?? "no PR")))
  }
  return .init(revision: revision, shellId: suite, profileName: "Inspector",
    dark: dark, activeTabId: 1, sidebarWidth: 280, tabs: tabs)
}
let controller = RadiusNativeBrowserShellController(sourceView: source, state: state(),
  intentHandler: { intents.append($0) }, sidebarPreferenceStore: .init(defaults: defaults))
controller.debugSetReducedMotion(true)
precondition(controller.attach())
defer { controller.detach(); window.orderOut(nil); window.close() }
func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
func settle() { canvas.layoutSubtreeIfNeeded(); RunLoop.current.run(until: Date().addingTimeInterval(0.2)) }
settle()
let sidebar = descendants(canvas).first { $0.accessibilityIdentifier() == "radius.native-shell.sidebar" }!
let rows = descendants(sidebar).compactMap { $0 as? RadiusNativeTabRowView }.filter { $0.item.kind == .tab }
precondition(rows.count == examples.count, "Must use the actual production tab rows")
let badges = descendants(sidebar).compactMap { $0 as? RadiusNativeChatIndicatorsView }.filter { !$0.isHiddenOrHasHiddenAncestor }
precondition(badges.count == examples.filter { $0.1 != nil }.count, "Only chats with a pull request show a badge")
for badge in badges {
  precondition(badge.bounds.width > 0)
  let close = badge.superview!.subviews.compactMap { $0 as? NSButton }.first { $0 !== badge && $0.frame.width > 0 }
  if let close { precondition(!badge.frame.intersects(close.frame), "PR badge overlaps close control") }
  badge.performClick(nil)
}
precondition(intents.count == badges.count, "Every badge dispatches through the production sidebar")
let screenRect = window.convertToScreen(sidebar.convert(sidebar.bounds, to: nil))
precondition(display.frame.contains(window.frame))
window.orderFrontRegardless()
settle()
func save(_ object: Any, _ name: String) throws {
  try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys]).write(to: output.appendingPathComponent(name))
}
func capture(_ name: String) throws {
  settle()
  let image = sidebar.bitmapImageRepForCachingDisplay(in: sidebar.bounds)!
  sidebar.cacheDisplay(in: sidebar.bounds, to: image)
  try image.representation(using: .png, properties: [:])!.write(to: output.appendingPathComponent(name))
}
try capture("sidebar-light.png")
window.appearance = NSAppearance(named: .darkAqua)
controller.update(state: state(dark: true, revision: 2), animated: false)
try capture("sidebar-dark.png")
window.appearance = NSAppearance(named: .aqua)
controller.update(state: state(revision: 3), animated: false)
settle()
if let recorderPath = env["INSPECTOR_SIDEBAR_RECORDER"] {
  var timebase = mach_timebase_info_data_t()
  mach_timebase_info(&timebase)
  let hostNS = mach_continuous_time() * UInt64(timebase.numer) / UInt64(timebase.denom)
  let rect = CGRect(x: screenRect.minX - window.frame.minX, y: window.frame.maxY - screenRect.maxY,
    width: screenRect.width, height: screenRect.height)
  try save(["revision": 1, "receivedWallUnixNs": String(UInt64(Date().timeIntervalSince1970 * 1e9)),
    "receivedMonotonicNs": String(hostNS), "rect": ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height],
    "devicePixelRatio": window.backingScaleFactor, "innerWidth": canvas.bounds.width, "innerHeight": canvas.bounds.height,
    "reason": "native-AppKit-sidebar-bounds"], "sidebar-geometry.json")
  let recorder = Process()
  recorder.executableURL = URL(fileURLWithPath: recorderPath)
  recorder.arguments = ["--mode", "duration", "--pid", String(ProcessInfo.processInfo.processIdentifier),
    "--geometry-file", output.appendingPathComponent("sidebar-geometry.json").path,
    "--output-dir", output.appendingPathComponent("capture").path, "--duration", "12", "--fps", "30", "--hide-cursor",
    "--ready-file", output.appendingPathComponent("capture-ready.json").path]
  try recorder.run()
  let deadline = Date().addingTimeInterval(15)
  while !FileManager.default.fileExists(atPath: output.appendingPathComponent("capture-ready.json").path) {
    precondition(recorder.isRunning && Date() < deadline, "Recorder did not become ready")
    RunLoop.current.run(until: Date().addingTimeInterval(0.05))
  }
  let ready = try JSONSerialization.jsonObject(with: Data(contentsOf: output.appendingPathComponent("capture-ready.json"))) as! [String: String]
  precondition(ready["windowID"] == String(window.windowNumber) && ready["processID"] == String(ProcessInfo.processInfo.processIdentifier))
  for (index, status) in ["ready", "pending", "failed", "merged", "merged", "ready"].enumerated() {
    let dark = index >= 4
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    controller.update(state: state(dark: dark, firstStatus: status, revision: 4 + index), animated: false)
    RunLoop.current.run(until: Date().addingTimeInterval(1.75))
  }
  while recorder.isRunning { RunLoop.current.run(until: Date().addingTimeInterval(0.1)) }
  precondition(recorder.terminationStatus == 0)
}
try save(["ok": true, "scope": "Shipping RadiusNativeBrowserShellController and RadiusNativeTabRowView, controlled metadata fixture; not a full Radius application session.",
  "rowCount": rows.count, "badgeCount": badges.count, "intents": intents,
  "sidebar": NSStringFromRect(sidebar.bounds), "displayID": displayID], "result.json")
print("Production native sidebar rows, badge click routing, light/dark capture passed")
}

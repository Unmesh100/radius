import AppKit
@testable import RadiusNativeTabs

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let output = ProcessInfo.processInfo.environment["INSPECTOR_SMOKE_OUTPUT"]!
let displayID = UInt32(ProcessInfo.processInfo.environment["CODEX_VIRTUAL_DISPLAY_ID"]!)!
guard let display = NSScreen.screens.first(where: { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID }) else { fatalError("Missing leased display") }
let content = NSView(frame: NSRect(x: 0, y: 0, width: 520, height: 410))
content.wantsLayer = true
content.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
let window = NSWindow(contentRect: NSRect(x: display.frame.minX + 60, y: display.frame.minY + 60, width: 520, height: 410), styleMask: [.titled], backing: .buffered, defer: false)
window.title = "Radius native task indicators"
window.contentView = content
let statuses = ["ready", "pending", "failed", "blocked", "queued", "merged", "closed", "draft", "unknown"]
for (index, status) in statuses.enumerated() {
  let y = 360 - CGFloat(index) * 36
  let title = NSTextField(labelWithString: "Chat on worktree · \(status)")
  title.frame = NSRect(x: 24, y: y, width: 370, height: 24)
  title.font = .systemFont(ofSize: 13)
  content.addSubview(title)
  let badge = RadiusNativeChatIndicatorsView()
  badge.apply(.init(worktree: true, pullRequest: status, pullRequestCount: 1, tooltip: "PR #42 · \(status)"))
  content.addSubview(badge)
  title.frame = badge.layoutBadge(title: title.frame)
  precondition(title.frame.maxX < badge.frame.minX, "Title and badge overlap")
  precondition(badge.frame.width == 18, "The PR uses one icon slot")
  var clicked = false
  badge.onOpen = { clicked = true }
  badge.performClick(nil)
  precondition(clicked, "Inspector command not dispatched")
}
let localBadge = RadiusNativeChatIndicatorsView()
let localTitle = CGRect(x: 24, y: 0, width: 370, height: 24)
localBadge.apply(.init(worktree: true, pullRequest: "ready"))
localBadge.apply(.init(worktree: true))
precondition(localBadge.isHidden && localBadge.layoutBadge(title: localTitle) == localTitle,
             "Local branches must leave the full title width available")
// Old snapshots decode without annotations; newly annotated snapshots round-trip.
let decoded = try JSONDecoder().decode(RadiusNativeTab.self, from: Data("{\"tabId\":1,\"title\":\"Chat\"}".utf8))
precondition(decoded.chatIndicators == nil)
let tab = RadiusNativeTab(tabId: 1, title: "Chat", chatIndicators: .init(worktree: true, pullRequest: "ready", pullRequestCount: 1))
let roundTrip = try JSONDecoder().decode(RadiusNativeTab.self, from: JSONEncoder().encode(tab))
precondition(roundTrip == tab)
window.orderFrontRegardless()
RunLoop.current.run(until: Date().addingTimeInterval(0.2))
let bitmap = content.bitmapImageRepForCachingDisplay(in: content.bounds)!
content.cacheDisplay(in: content.bounds, to: bitmap)
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output + "/native-indicators.png"))
window.orderOut(nil)
print("Native badge geometry, command, Codable and rendering smoke passed")

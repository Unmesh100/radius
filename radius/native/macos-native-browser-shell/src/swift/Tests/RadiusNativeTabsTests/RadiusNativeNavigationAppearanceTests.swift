import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class RadiusNativeNavigationAppearanceTests: XCTestCase {
  private final class PointerWindow: NSWindow {
    var pointer = NSPoint(x: -100, y: -100)
    override var mouseLocationOutsideOfEventStream: NSPoint { pointer }
  }
  private func buttons(in controls: RadiusNativeNavigationControlsView) -> [NSButton] {
    controls.subviews.compactMap { $0 as? NSButton }
  }

  func testSidebarToggleMirrorsTheOriginalGlyphAtTheSameSize() throws {
    let controls = RadiusNativeNavigationControlsView()
    let toggle = try XCTUnwrap(buttons(in: controls).first { $0.accessibilityLabel() == "Toggle Sidebar" })
    func raster(onRight: Bool) throws -> NSBitmapImageRep {
      controls.update(activeTab: nil, sidebarCollapsed: false, sidebarOnRight: onRight, dark: false)
      let image = try XCTUnwrap(toggle.image)
      XCTAssertEqual(image.size, CGSize(width: 20, height: 20))
      return try XCTUnwrap(NSBitmapImageRep(data: try XCTUnwrap(image.tiffRepresentation)))
    }
    let left = try raster(onRight: false)
    let right = try raster(onRight: true)
    XCTAssertEqual(left.pixelsWide, right.pixelsWide)
    XCTAssertEqual(left.pixelsHigh, right.pixelsHigh)
    for y in 0..<left.pixelsHigh {
      for x in 0..<left.pixelsWide {
        XCTAssertEqual(left.colorAt(x: x, y: y)!.alphaComponent,
          right.colorAt(x: left.pixelsWide - 1 - x, y: y)!.alphaComponent, accuracy: 0.06)
      }
    }
  }

  func testNavigationInkFollowsRadiusThemeInsteadOfAmbientAppKitAppearance() throws {
    _ = NSApplication.shared
    let controls = RadiusNativeNavigationControlsView()
    let ambient = try XCTUnwrap(NSAppearance(named: .aqua))
    var failure: Error?
    ambient.performAsCurrentDrawingAppearance {
      do {
        // Reuse the same controls across theme and loading-state changes.
        for dark in [true, false, true] {
          controls.update(activeTab: .init(tabId: 1, title: "Test", loading: dark,
            canGoBack: true, canGoForward: false), sidebarCollapsed: false, dark: dark)
          XCTAssertEqual(buttons(in: controls).count, 4)
          for button in buttons(in: controls) {
            let color = try XCTUnwrap(button.contentTintColor?.usingColorSpace(.sRGB))
            let label = button.accessibilityLabel() ?? "Navigation button"
            if dark { XCTAssertGreaterThan(color.redComponent, 0.9, label) }
            else { XCTAssertLessThan(color.redComponent, 0.15, label) }
            XCTAssertEqual(color.redComponent, color.greenComponent, accuracy: 0.001)
            XCTAssertEqual(color.redComponent, color.blueComponent, accuracy: 0.001)
            XCTAssertEqual(color.alphaComponent, button.isEnabled ? (button.state == .on ? 1 : 0.72) : 0.46, accuracy: 0.001)
            XCTAssertEqual(button.alphaValue, button.isEnabled ? 1 : 0.38, accuracy: 0.001)
          }
        }
      } catch { failure = error }
    }
    if let failure { throw failure }
  }

  func testHoverUsesTheSameThemeInkAndDisabledButtonsStayUnhighlighted() throws {
    let window = PointerWindow(contentRect: .init(x: 0, y: 0, width: 400, height: 200),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let controls = RadiusNativeNavigationControlsView(frame: .init(x: 0, y: 0, width: 130, height: 28))
    window.contentView?.addSubview(controls)
    let event = try XCTUnwrap(NSEvent.enterExitEvent(with: .mouseEntered, location: .zero,
      modifierFlags: [], timestamp: 1, windowNumber: 0, context: nil,
      eventNumber: 1, trackingNumber: 1, userData: nil))
    for dark in [true, false] {
      controls.update(activeTab: .init(tabId: 1, title: "Test", canGoBack: true),
        sidebarCollapsed: false, dark: dark)
      controls.layoutSubtreeIfNeeded()
      for button in buttons(in: controls) {
        window.pointer = button.convert(.init(x: button.bounds.midX, y: button.bounds.midY), to: nil)
        button.mouseEntered(with: event)
        let color = try XCTUnwrap(button.layer?.backgroundColor.flatMap(NSColor.init(cgColor:))?
          .usingColorSpace(.sRGB))
        if button.isEnabled {
          if dark { XCTAssertGreaterThan(color.redComponent, 0.9) }
          else { XCTAssertLessThan(color.redComponent, 0.15) }
          XCTAssertEqual(color.alphaComponent, dark ? 0.12 : 0.07, accuracy: 0.001)
        } else { XCTAssertEqual(color.alphaComponent, 0) }
        window.pointer = .init(x: -100, y: -100)
        button.mouseExited(with: event)
        XCTAssertEqual(button.layer?.backgroundColor?.alpha, 0)
      }
    }
  }

  func testRenderedNavigationSymbolsHaveTheCorrectPolarityInBothThemes() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 160, height: 40),
      styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let controls = RadiusNativeNavigationControlsView(frame: .init(x: 0, y: 0, width: 130, height: 28))
    window.contentView?.addSubview(controls)
    for dark in [false, true] {
      // Radius's theme may differ from the host window or system preference.
      window.appearance = NSAppearance(named: dark ? .aqua : .darkAqua)
      controls.update(activeTab: .init(tabId: 1, title: "Test", canGoBack: true, canGoForward: true),
        sidebarCollapsed: false, dark: dark)
      controls.layoutSubtreeIfNeeded()
      for button in buttons(in: controls) {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
          pixelsWide: 56, pixelsHigh: 56, bitsPerSample: 8, samplesPerPixel: 4,
          hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = button.bounds.size
        bitmap.bitmapData?.initialize(repeating: 0, count: bitmap.bytesPerRow * bitmap.pixelsHigh)
        button.cacheDisplay(in: button.bounds, to: bitmap)
        var ink: CGFloat = 0
        var luminance: CGFloat = 0
        for y in 0..<bitmap.pixelsHigh { for x in 0..<bitmap.pixelsWide {
          let color = try XCTUnwrap(bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB))
          ink += color.alphaComponent
          luminance += color.redComponent * color.alphaComponent
        } }
        let label = button.accessibilityLabel() ?? "Navigation button"
        XCTAssertGreaterThan(ink, 10, "The symbol must actually render: \(label)")
        if dark { XCTAssertGreaterThan(luminance / max(ink, 1), 0.7, label) }
        else { XCTAssertLessThan(luminance / max(ink, 1), 0.3, label) }
        if let directory = ProcessInfo.processInfo.environment["RADIUS_NAVIGATION_RENDER_DIR"] {
          let name = "\(dark ? "dark" : "light")-\(label).png"
          try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            .write(to: URL(fileURLWithPath: directory).appendingPathComponent(name))
        }
      }
    }
    XCTAssertFalse(window.isVisible)
  }
}

#import "../src/tab_switcher_bridge.mm"
#import <objc/runtime.h>

// Replace only screen enumeration while exercising the production conversion.
// No windows are created or displayed with these synthetic screen objects.
@interface SwitcherTestScreen : NSObject
@property(nonatomic) NSRect frame;
@property(nonatomic) CGFloat backingScaleFactor;
@end
@implementation SwitcherTestScreen
@end

static NSArray* testScreens;
static id ScreensForTest(id self, SEL selector) { return testScreens; }

static SwitcherTestScreen* Screen(NSRect frame, CGFloat scale) {
  SwitcherTestScreen* screen = [SwitcherTestScreen new];
  screen.frame = frame;
  screen.backingScaleFactor = scale;
  return screen;
}

static NSDictionary* Bounds(CGFloat x, CGFloat y, CGFloat width, CGFloat height) {
  return @{@"x" : @(x),
    @"y" : @(y),
    @"width" : @(width),
    @"height" : @(height)};
}

static void ExpectRect(NSRect actual, NSRect expected) {
  NSCAssert(NSEqualRects(actual, expected), @"Expected %@, got %@",
    NSStringFromRect(expected), NSStringFromRect(actual));
}

static void TestDisplayArrangements() {
  Method screensMethod = class_getClassMethod(NSScreen.class, @selector(screens));
  IMP original = method_setImplementation(screensMethod, (IMP)ScreensForTest);
  @try {
    SwitcherTestScreen* primary = Screen(NSMakeRect(0, 0, 1440, 900), 2);
    for (SwitcherTestScreen* secondary in @[
           Screen(NSMakeRect(1440, -540, 3440, 1440), 1), // Top-aligned ultrawide.
           Screen(NSMakeRect(1440, 0, 2560, 1440), 1),    // Taller, bottom-aligned.
           Screen(NSMakeRect(0, 900, 1920, 1080), 1),     // Above the primary.
           Screen(NSMakeRect(-1920, 200, 1920, 1080), 2), // Left, with vertical offset.
           Screen(NSMakeRect(0, -1080, 1920, 1080), 1),   // Below the primary.
         ]) {
      testScreens = @[ primary, secondary ];
      ExpectRect(ScreenRectToCocoaRect(Bounds(100, 100, 800, 600)),
        NSMakeRect(100, 200, 800, 600));
      // Independent native content rect on each secondary; Electron reports
      // top-left desktop DIPs, including negative x/y, without pixel scaling.
      NSRect browser = NSMakeRect(secondary.frame.origin.x + 100,
        NSMaxY(secondary.frame) - 700, 1000, 600);
      ExpectRect(ScreenRectToCocoaRect(Bounds(browser.origin.x,
                   900 - NSMaxY(browser), 1000, 600)),
        browser);
    }
    testScreens = @[ Screen(NSMakeRect(0, 0, 3840, 2160), 1) ];
    ExpectRect(ScreenRectToCocoaRect(Bounds(1800, 500, 1200, 800)),
      NSMakeRect(1800, 860, 1200, 800));
  } @finally {
    method_setImplementation(screensMethod, original);
    testScreens = nil;
  }
  puts("tab-switcher positioning: passed large, stacked, left/right, mixed-scale displays");
}

static void TestSingleRowFitsWindow() {
  NSArray* tabs = @[ @{}, @{}, @{}, @{}, @{} ];
  for (NSNumber* width in @[ @600, @1100 ]) {
    NSSize size = NSMakeSize(width.doubleValue, 480);
    BSTabSwitcherContentView* view = [[BSTabSwitcherContentView alloc]
      initWithPayload:@{@"tabs" : tabs}
        containerSize:size];
    NSRect previous = NSZeroRect;
    NSUInteger count = 0;
    for (NSView* card in view.subviews) {
      if (![card isKindOfClass:BSTabSwitcherCard.class]) continue;
      NSRect frame = card.frame;
      NSCAssert(NSContainsRect(view.bounds, frame), @"Every card must fit in the window");
      if (count > 0) {
        NSCAssert(NSMinY(frame) == NSMinY(previous), @"All cards must share a row");
        NSCAssert(NSMinX(frame) > NSMaxX(previous), @"Adjacent cards must have a gap");
      }
      previous = frame;
      count++;
    }
    NSCAssert(count == tabs.count, @"Display every selectable card");
  }
}

// Opt-in live integration: create the actual production switcher on the leased
// display, check initial and updated panel geometry against AppKit's window,
// then close both windows. Never activate the app or send global keyboard input.
static void TestLivePanel() {
  const char* displayId = getenv("CODEX_VIRTUAL_DISPLAY_ID");
  NSCAssert(displayId, @"Live test requires the virtual-display-run wrapper");
  NSScreen* target = nil;
  for (NSScreen* screen in NSScreen.screens) {
    if ([screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == strtoul(displayId, nullptr, 10)) {
      target = screen;
    }
  }
  NSCAssert(target, @"Leased display must be available");
  NSRect browser = NSMakeRect(NSMinX(target.frame) + 100, NSMinY(target.frame) + 100, 1200, 700);
  NSCAssert(NSContainsRect(target.frame, browser), @"Keep all test windows on the leased display");
  NSWindow* window = [[NSWindow alloc] initWithContentRect:browser
                                                 styleMask:NSWindowStyleMaskBorderless
                                                   backing:NSBackingStoreBuffered
                                                     defer:NO];
  window.releasedWhenClosed = NO;
  window.backgroundColor = NSColor.windowBackgroundColor;
  [window orderFrontRegardless];
  NSMutableDictionary* payload = [@{
    @"bounds" : Bounds(browser.origin.x, NSMaxY(NSScreen.screens.firstObject.frame) - NSMaxY(browser), 1200, 700),
    @"tabs" : @[ @{@"id" : @1,
                  @"title" : @"First page"},
      @{@"id" : @2,
        @"title" : @"Second page"} ],
    @"selectedIndex" : @1,
  } mutableCopy];
  NSCAssert(StartSwitcherSession(@"position-test", window.contentView, payload), @"Start must succeed");
  BSTabSwitcherSession* session = SwitcherSessions()[@"position-test"];
  ExpectRect(session.panel.frame, [window convertRectToScreen:window.contentView.bounds]);
  NSCAssert(session.panel.visible && session.panel.screen == target, @"Panel must be visible on the browser's display");
  browser.origin.x += 80;
  browser.size.width -= 160;
  [window setFrame:browser display:YES];
  payload[@"bounds"] = Bounds(browser.origin.x, NSMaxY(NSScreen.screens.firstObject.frame) - NSMaxY(browser), browser.size.width, browser.size.height);
  NSCAssert(UpdateSwitcherSession(@"position-test", payload), @"Update must succeed");
  ExpectRect(session.panel.frame, [window convertRectToScreen:window.contentView.bounds]);
  ExpectRect(session.contentView.frame, window.contentView.bounds);
  NSCAssert(EndSwitcherSession(@"position-test"), @"End must succeed");
  NSCAssert(!session.panel.visible, @"Panel must close");
  [window close];
  puts("tab-switcher live panel: passed start, move/resize update, display ownership and cleanup");
}

int main(int argc, const char* argv[]) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    TestDisplayArrangements();
    TestSingleRowFitsWindow();
    if (argc > 1 && strcmp(argv[1], "--live") == 0) TestLivePanel();
  }
  return 0;
}

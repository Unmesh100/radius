// Real controller + local NSEvent monitor, with hidden test windows only.
// No user profile, app activation, global keyboard input, or external auth.
#import <AppKit/AppKit.h>
static NSString* recordedAction;
static NSString* actionReply;
#define RADIUS_SETTINGS_STUB_ACTION_REPLY(json) actionReply
#define RADIUS_SETTINGS_STUB_ACTION(json) recordedAction = [json copy]
#import "../src/macos_settings_bridge.mm"

static NSUInteger checks;
static void Check(BOOL condition, NSString* message) {
  checks++;
  if (!condition) {
    NSLog(@"FAIL: %@", message);
    exit(1);
  }
}

@interface CloseRoutingWindow : NSWindow
@property(nonatomic) NSUInteger closeRequests;
@property(nonatomic, strong) NSWindow* fixtureSheet;
@end
@implementation CloseRoutingWindow
- (NSWindow*)attachedSheet {
  return self.fixtureSheet ?: [super attachedSheet];
}
- (void)performClose:(id)sender {
  self.closeRequests++;
  [super performClose:sender];
}
@end

// Model the observed AppKit recording badge without starting screen capture or
// constructing the private system window. All other window behavior stays real.
@interface SharingIndicatorRoutingWindow : NSWindow
@end
@implementation SharingIndicatorRoutingWindow
- (BOOL)isKindOfClass:(Class)type {
  if (type && [NSStringFromClass(type) isEqual:@"NSLocalWindowSharingWindow"]) return YES;
  return [super isKindOfClass:type];
}
@end

// Observe responder restoration without ever ordering a test window onscreen.
@interface ReferenceReturnWindow : NSWindow
@property(nonatomic) NSUInteger restoreRequests;
@end
@implementation ReferenceReturnWindow
- (BOOL)isVisible {
  return YES;
}
- (void)makeKeyAndOrderFront:(id)sender {
  self.restoreRequests++;
}
@end

@interface CloseRoutingController : PreferencesWindowController
@property(nonatomic) BOOL vetoClose;
@property(nonatomic) NSUInteger closeNotifications;
@end
@implementation CloseRoutingController
- (BOOL)windowShouldClose:(NSWindow*)sender {
  return !self.vetoClose;
}
- (void)windowWillClose:(NSNotification*)notification {
  self.closeNotifications++;
  [super windowWillClose:notification];
}
@end

static NSWindow* HiddenWindow(Class type) {
  NSWindow* window = [[type alloc] initWithContentRect:NSMakeRect(0, 0, 320, 200)
                                             styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
                                               backing:NSBackingStoreBuffered
                                                 defer:NO];
  window.releasedWhenClosed = NO;
  return window;
}
static NSEvent* Key(NSWindow* window, NSString* key = @"w", NSEventModifierFlags modifiers = NSEventModifierFlagCommand,
  NSEventType type = NSEventTypeKeyDown) {
  return [NSEvent keyEventWithType:type
                          location:NSZeroPoint
                     modifierFlags:modifiers
                         timestamp:0
                      windowNumber:window ? window.windowNumber : 0
                           context:nil
                        characters:key
       charactersIgnoringModifiers:key
                         isARepeat:NO
                           keyCode:[key isEqual:@"\x1b"] ? 53 : 13];
}
static void Dispatch(NSWindow* window) { [NSApp sendEvent:Key(window)]; }

static void CheckShortcutReferenceContent(void) {
  PreferencesWindowController* controller = [[PreferencesWindowController alloc] init];
  NSDictionary* command = @{
    @"id" : @"custom.dashboard",
    @"label" : @"My dashboard",
    @"description" : @"Open my dashboard",
    @"category" : @"radius",
    @"accelerator" : @"Command+Alt+K",
    @"display" : @"⌥⌘K",
    @"normalizedAlternateAccelerators" : @[ @"control+alt+t" ],
    @"alternateDisplays" : @[ @"⌃⌥T" ],
  };
  NSDictionary* pane = @{
    @"id" : @"shortcuts",
    @"label" : @"Keyboard Shortcuts",
    @"kind" : @"shortcuts",
    @"shortcuts" : @{@"commands" : @[ command ], @"categories" : @[ @{@"id" : @"radius", @"label" : @"Radius"} ]},
  };
  NSDictionary* snapshot = @{
    @"selectedPaneId" : @"shortcuts",
    @"selectedToolbarItemId" : @"shortcuts",
    @"metadata" : @{},
    @"toolbarItems" : @[ @{@"id" : @"shortcuts", @"paneId" : @"shortcuts", @"label" : @"Shortcuts"} ],
    @"panes" : @{@"shortcuts" : pane},
  };
  controller.snapshot = snapshot;
  controller.selectedPaneId = @"shortcuts";
  controller.shortcutReference = YES;
  [controller rebuildPaneContent];
  Check([controller.shortcutSearchField.accessibilityLabel isEqual:@"Filter Shortcuts"], @"Reference has a labeled real native search field");
  Check([[controller visibleShortcutCommandsForPane:pane] count] == 1, @"Custom command reaches native grouped results");
  NSMutableArray<NSView*>* pending = [NSMutableArray arrayWithObject:controller.shortcutListView];
  BOOL foundAlternate = NO;
  while (pending.count) {
    NSView* view = pending.lastObject;
    [pending removeLastObject];
    [pending addObjectsFromArray:view.subviews];
    if ([view isKindOfClass:NSTextField.class] && [((NSTextField*)view).stringValue isEqual:@"⌃⌥T"]) {
      foundAlternate = YES;
      Check(NSContainsRect(view.superview.bounds, view.frame), @"Alternate binding fits inside its command group");
    }
  }
  Check(foundAlternate, @"Alternate binding is visible, not just searchable metadata");
  for (NSString* query in @[ @"dashboard", @"cmd+alt+k", @"ctrl+alt+t", @"⌃⌥T" ]) {
    controller.shortcutSearchQuery = query;
    Check([[controller visibleShortcutCommandsForPane:pane] count] == 1, @"Action, primary and alternate chord searches resolve custom binding");
  }
  controller.shortcutSearchQuery = @"no matching action";
  [controller rebuildShortcutResultsForPane:pane];
  Check([[controller visibleShortcutCommandsForPane:pane] count] == 0, @"No matches yields an empty result, never unrelated defaults");
  controller.shortcutSearchQuery = @"dashboard";
  controller.shortcutSearchField.stringValue = @"dashboard";
  [controller.window makeFirstResponder:controller.shortcutSearchField];
  NSTextField* search = controller.shortcutSearchField;
  Check([controller updateWithSnapshotJson:JsonString(snapshot)], @"Background snapshot refresh succeeds");
  Check(controller.shortcutSearchField == search, @"Unchanged refresh preserves the native input instance");
  Check([controller.shortcutSearchField.stringValue isEqual:@"dashboard"], @"Refresh keeps the entered query");
  Check(!controller.window.visible, @"Native content tests never order the window onscreen");
}

static void CheckSearchSiteSaveRetry(void) {
  PreferencesWindowController* controller = [[PreferencesWindowController alloc] init];
  [controller editSearchSite:@{@"profileId" : @"test"}];
  NSWindow* window = controller.window.attachedSheet;
  NSButton* save = (NSButton*)window.defaultButtonCell.controlView;
  RadiusSearchSiteAlert* sheet = (RadiusSearchSiteAlert*)save.target;
  Check([sheet isKindOfClass:RadiusSearchSiteAlert.class], @"Save belongs to the site sheet");
  NSMutableArray<NSTextField*>* fields = [NSMutableArray array];
  for (NSView* view in sheet.accessoryView.subviews) {
    if ([view isKindOfClass:NSTextField.class] && [(NSTextField*)view isEditable]) [fields addObject:(NSTextField*)view];
  }
  Check(fields.count == 3, @"All three site fields are editable");
  fields[0].stringValue = @"Team Docs";
  fields[1].stringValue = @"team";
  fields[2].stringValue = @"https://docs.example/find";
  actionReply = JsonString(@{@"success" : @NO,
    @"error" : @"Missing %s"});
  [save performClick:nil];
  Check(controller.window.attachedSheet == window && [sheet.informativeText isEqual:@"Missing %s"], @"Failed save keeps the editor open with its error");
  Check([fields[0].stringValue isEqual:@"Team Docs"] && [fields[1].stringValue isEqual:@"team"] &&
          [fields[2].stringValue isEqual:@"https://docs.example/find"],
    @"Failed save preserves every input");
  fields[2].stringValue = @"https://docs.example/find?q=%s";
  actionReply = JsonString(@{@"success" : @YES});
  [save performClick:nil];
  Check([ParseSnapshotJson(recordedAction)[@"template"] isEqual:fields[2].stringValue], @"Retry submits the corrected template");
  [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.3]];
  Check(controller.window.attachedSheet == nil, @"Successful retry dismisses the site sheet");
  actionReply = nil;
}

int main() {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    CheckShortcutReferenceContent();
    CheckSearchSiteSaveRetry();
    CloseRoutingController* controller = [[CloseRoutingController alloc] init];
    // Replace only the test window, retaining the real controller/monitor.
    CloseRoutingWindow* window = (CloseRoutingWindow*)HiddenWindow(CloseRoutingWindow.class);
    controller.window = window;
    window.delegate = controller;
    NSWindow* browser = HiddenWindow(NSWindow.class);

    Check(![controller handleSettingsNavigationKeyEvent:Key(browser)], @"Other windows retain Cmd+W");
    Check(![controller handleSettingsNavigationKeyEvent:Key(nil)], @"Missing event ownership never closes Settings");
    Check(![controller handleSettingsNavigationKeyEvent:Key(window, @"w", 0)], @"Plain W remains input");
    for (NSNumber* extra in @[ @(NSEventModifierFlagShift), @(NSEventModifierFlagOption), @(NSEventModifierFlagControl) ])
      Check(![controller handleSettingsNavigationKeyEvent:Key(window, @"w", NSEventModifierFlagCommand | extra.unsignedIntegerValue)], @"Modified close chords remain untouched");
    Check(![controller handleSettingsNavigationKeyEvent:Key(window, @"w", NSEventModifierFlagCommand, NSEventTypeKeyUp)], @"Key-up is not another close");
    Check(window.closeRequests == 0, @"Unowned/other input cannot close Settings");

    ShortcutRecorderControl* recorder = [[ShortcutRecorderControl alloc] initWithFrame:NSMakeRect(0, 0, 160, 24)];
    recorder.commandId = @"tabs.close";
    [window.contentView addSubview:recorder];
    Check([window makeFirstResponder:recorder] && recorder.recordingShortcut, @"Real recorder has focus");
    Dispatch(window);
    NSDictionary* action = [NSJSONSerialization JSONObjectWithData:[recordedAction dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    Check([action[@"accelerator"] isEqual:@"Command+W"], @"Recorder captures Cmd+W");
    Check(!recorder.recordingShortcut && window.closeRequests == 0, @"Recording does not close Settings");
    [window makeFirstResponder:nil];
    [recorder removeFromSuperview];

    NSPanel* modal = (NSPanel*)HiddenWindow(NSPanel.class);
    [window addChildWindow:modal ordered:NSWindowAbove];
    Dispatch(modal);
    Dispatch(window);
    Check(window.closeRequests == 0, @"Modal child and parent chords do not close behind confirmation UI");
    [window removeChildWindow:modal];
    [modal orderOut:nil];
    window.fixtureSheet = modal;
    Dispatch(window);
    Check(window.closeRequests == 0, @"Attached sheet blocks closing its Settings parent");
    window.fixtureSheet = nil;

    controller.vetoClose = YES;
    Dispatch(window);
    Check(window.closeRequests == 1 && controller.closeNotifications == 0, @"Normal close validation can veto");
    controller.vetoClose = NO;
    NSTextField* field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 160, 24)];
    [window.contentView addSubview:field];
    [window makeFirstResponder:field];
    Dispatch(window);
    Check(window.closeRequests == 2 && controller.closeNotifications == 1, @"Text-field Cmd+W takes the normal close callback exactly once");
    [window makeFirstResponder:nil];

    // Same owned routing for transient Settings descendants; no browser routing.
    for (Class panelClass in @[ RadiusSettingsMenuPanel.class, RadiusSettingsPopoverWindow.class ]) {
      CloseRoutingWindow* parent = (CloseRoutingWindow*)HiddenWindow(CloseRoutingWindow.class);
      controller.window = parent;
      parent.delegate = controller;
      NSWindow* popup = HiddenWindow(panelClass);
      [parent addChildWindow:popup ordered:NSWindowAbove];
      NSUInteger notifications = controller.closeNotifications;
      Dispatch(popup);
      Check(parent.closeRequests == 1 && controller.closeNotifications == notifications + 1, @"Transient descendant closes its Settings owner");
      [parent removeChildWindow:popup];
      [popup orderOut:nil];
      [parent orderOut:nil];
    }
    CloseRoutingWindow* reopened = (CloseRoutingWindow*)HiddenWindow(CloseRoutingWindow.class);
    controller.window = reopened;
    reopened.delegate = controller;
    Check([controller handleSettingsNavigationKeyEvent:Key(reopened, @"W", NSEventModifierFlagCommand | NSEventModifierFlagCapsLock)], @"Caps Lock still means Cmd+W");
    Check(reopened.closeRequests == 1, @"Reopened Settings retains the handler");
    CloseRoutingWindow* reference = (CloseRoutingWindow*)HiddenWindow(CloseRoutingWindow.class);
    controller.window = reference;
    reference.delegate = controller;
    controller.selectedPaneId = @"shortcuts";
    Check(![controller handleSettingsNavigationKeyEvent:Key(reference, @"\x1b", 0)], @"Ordinary Settings keeps its Escape semantics");
    controller.shortcutReference = YES;
    Check(![controller handleSettingsNavigationKeyEvent:Key(browser, @"\x1b", 0)], @"Reference Escape is scoped to its own window");
    Check(![controller handleSettingsNavigationKeyEvent:Key(reference, @"\x1b", NSEventModifierFlagShift)], @"Modified Escape is untouched");
    NSWindow* referencePopup = HiddenWindow(RadiusSettingsMenuPanel.class);
    [reference addChildWindow:referencePopup ordered:NSWindowAbove];
    Check(![controller handleSettingsNavigationKeyEvent:Key(referencePopup, @"\x1b", 0)], @"A popup owns Escape before the reference");
    [reference removeChildWindow:referencePopup];
    [referencePopup orderOut:nil];
    reference.fixtureSheet = modal;
    [controller handleSettingsNavigationKeyEvent:Key(reference, @"\x1b", 0)];
    Check(reference.closeRequests == 0, @"Escape cannot dismiss behind a sheet");
    reference.fixtureSheet = nil;
    ShortcutRecorderControl* referenceRecorder = [[ShortcutRecorderControl alloc] initWithFrame:NSMakeRect(0, 0, 160, 24)];
    referenceRecorder.commandId = @"tabs.close";
    [reference.contentView addSubview:referenceRecorder];
    [reference makeFirstResponder:referenceRecorder];
    Check(referenceRecorder.recordingShortcut, @"Reference recorder is active");
    [controller handleSettingsNavigationKeyEvent:Key(reference, @"\x1b", 0)];
    Check(reference.closeRequests == 0 && !referenceRecorder.recordingShortcut, @"First Escape cancels recording, not the reference");
    [reference makeFirstResponder:nil];
    ReferenceReturnWindow* returnWindow = (ReferenceReturnWindow*)HiddenWindow(ReferenceReturnWindow.class);
    NSButton* returnField = [[NSButton alloc] initWithFrame:NSMakeRect(0, 0, 100, 24)];
    [returnWindow.contentView addSubview:returnField];
    controller.shortcutReturnWindow = returnWindow;
    controller.shortcutReturnResponder = returnField;
    // Older supported macOS versions may not expose the sharing badge class.
    NSWindow* sharingIndicator = NSClassFromString(@"NSLocalWindowSharingWindow")
                                   ? HiddenWindow(SharingIndicatorRoutingWindow.class)
                                   : nil;
    if (sharingIndicator) [reference addChildWindow:sharingIndicator ordered:NSWindowAbove];
    NSUInteger priorCloses = controller.closeNotifications;
    Check([controller handleSettingsNavigationKeyEvent:Key(reference, @"\x1b", 0)], @"Reference owns plain Escape");
    Check(reference.closeRequests == 1 && controller.closeNotifications == priorCloses + 1, @"Reference closes exactly once");
    Check(!controller.shortcutReference && !controller.shortcutReturnWindow && !controller.shortcutReturnResponder, @"Closing clears reference focus ownership");
    Check(returnWindow.restoreRequests == 1 && returnWindow.firstResponder == returnField, @"Closing restores the originating window and exact responder");
    if (sharingIndicator) [reference removeChildWindow:sharingIndicator];
    [sharingIndicator orderOut:nil];
    Check(!NSApp.active, @"Test never activated the app");
    NSLog(@"PASS: %lu Settings close routing checks", (unsigned long)checks);
  }
}

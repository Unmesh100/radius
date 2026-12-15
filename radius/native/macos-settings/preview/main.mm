// Standalone developer host for the real settings controller. This is not
// compiled into the addon. All emitted actions terminate in the fixture sink.
#import <AppKit/AppKit.h>
static void StubAction(NSString* json);
#define RADIUS_SETTINGS_STUB_ACTION(json) StubAction(json)
#import "../src/macos_settings_bridge.mm"
#import "password-preview.inc.mm"
#import "password-checks.inc.mm"
#import "password-import-checks.inc.mm"

static PreferencesWindowController* stubController;
static NSMutableDictionary* stubSnapshot;
static NSMutableArray* stubActions;
static NSString* stubFixturePath;
static NSString* stubStatePath;
static NSString* lastSavedState;
static RadiusSettingsQuestionPanel* stubQuestion;
static RadiusSettingsFormSheet* stubForm;
static RadiusSettingsPopover* stubColorEditor;

static NSDictionary* StubViewGeometry(NSView* view) {
  NSMutableArray* children = [NSMutableArray array];
  for (NSView* child in view.subviews) [children addObject:StubViewGeometry(child)];
  return @{@"class":NSStringFromClass(view.class), @"frame":NSStringFromRect(view.frame),
    @"bounds":NSStringFromRect(view.bounds), @"hidden":@(view.hidden), @"children":children};
}

static NSMutableDictionary* ReadObject(NSString* path) {
  NSData* data = [NSData dataWithContentsOfFile:path];
  id value = data ? [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingMutableContainers error:nil] : nil;
  return [value isKindOfClass:NSMutableDictionary.class] ? value : nil;
}

static BOOL SamePreference(NSDictionary* payload, NSDictionary* action) {
  return action[@"key"] && [payload[@"type"] isEqual:action[@"type"]] && [payload[@"key"] isEqual:action[@"key"]];
}

static void UpdateFixture(id object, NSDictionary* action) {
  if ([object isKindOfClass:NSMutableDictionary.class]) {
    NSMutableDictionary* row = object;
    if (SamePreference(row[@"actionPayload"], action)) {
      if (row[@"inputValue"]) row[@"inputValue"] = action[@"value"];
      if ([row[@"kind"] isEqual:@"radio"]) row[@"selected"] = @([row[@"actionPayload"][@"value"] isEqual:action[@"value"]]);
      for (NSString* key in @[ @"checkboxValue", @"toggleValue" ]) {
        if (row[key]) {
          row[key] = action[@"value"];
          row[@"actionPayload"][@"value"] = @(![action[@"value"] boolValue]);
        }
      }
    }
    for (NSString* key in @[ @"menuOptions", @"segmentOptions", @"appIconOptions" ]) {
      for (NSMutableDictionary* option in NativeArray(row[key]) ?: @[]) {
        if (SamePreference(option[@"actionPayload"], action)) {
          option[@"selected"] = @([option[@"actionPayload"][@"value"] isEqual:action[@"value"]]);
          if ([option[@"selected"] boolValue]) row[@"value"] = option[@"label"] ?: @"";
        }
      }
    }
    for (id value in row.allValues.copy) UpdateFixture(value, action);
  } else if ([object isKindOfClass:NSArray.class]) {
    for (id value in object) UpdateFixture(value, action);
  }
}

#import "sync-fixture.inc.mm"

static void ApplyFixtureAction(NSDictionary* action) {
  if ([action[@"type"] isEqual:@"browser-sync"] || [action[@"type"] isEqual:@"connect-workos-auth"]) ApplySyncFixtureAction(stubSnapshot, action);
  UpdateFixture(stubSnapshot, action);
  NSString* type = NativeString(action[@"type"],@"");
  NSArray* generalRows = stubSnapshot[@"panes"][@"general"][@"rows"];
  if ([type isEqual:@"set-default-download-directory"]) {
    NSMutableDictionary* row = (NSMutableDictionary*)RowWithId(generalRows,@"default-download-directory");
    row[@"description"] = action[@"directory"];
  }
  if ([type isEqual:@"set-ask-download-location"]) {
    NSMutableDictionary* row = (NSMutableDictionary*)RowWithId(generalRows,@"ask-download-location");
    row[@"checkboxValue"] = action[@"value"]; row[@"actionPayload"][@"value"] = @(![action[@"value"] boolValue]);
  }
  if ([type isEqual:@"set-update-channel"]) {
    NSMutableDictionary* row = (NSMutableDictionary*)RowWithId(generalRows, @"update-channel");
    for (NSMutableDictionary* option in row[@"segmentOptions"]) {
      option[@"selected"] = @([option[@"id"] isEqual:action[@"channel"]]);
      if ([option[@"selected"] boolValue]) row[@"description"] = option[@"description"] ?: @"";
    }
  }
  if ([type isEqual:@"check-for-updates"]) {
    NSMutableDictionary* row = (NSMutableDictionary*)RowWithId(generalRows,@"general-update");
    row[@"description"] = @"Up to date. Checked just now. Preview only.";
  }
  if ([type isEqual:@"set-default-chat-agent"]) {
    for (NSMutableDictionary* option in stubSnapshot[@"panes"][@"chat"][@"chat"][@"defaultAgentOptions"]) option[@"selected"] = @([option[@"id"] isEqual:action[@"agentId"]]);
  }
  if ([type isEqual:@"set-harness-active-setup-lane"] || [type isEqual:@"preview-agent-action"] || [type isEqual:@"preview-agent-disconnect"]) {
    for (NSMutableDictionary* agent in stubSnapshot[@"panes"][@"chat"][@"chat"][@"agentRows"]) {
      if (![agent[@"id"] isEqual:action[@"agentId"] ?: action[@"harnessId"]]) continue;
      NSString* requestedLane = action[@"setupLaneId"] ?: agent[@"activeSetupLaneId"] ?: agent[@"setupLanes"][0][@"id"];
      for (NSMutableDictionary* lane in agent[@"setupLanes"]) {
        BOOL matches = [lane[@"id"] isEqual:requestedLane];
        if ([type isEqual:@"set-harness-active-setup-lane"]) {
          lane[@"active"] = @(matches); agent[@"activeSetupLaneId"] = requestedLane;
        } else if (matches) {
          BOOL connected = ![type isEqual:@"preview-agent-disconnect"];
          lane[@"setupStatus"] = connected ? @"configured" : @"missing";
          if (![lane[@"apiKeyEditable"] boolValue]) lane[@"buttonLabel"] = connected ? @"Disconnect" : @"Connect";
          if (connected) lane[@"disconnectActionPayload"] = [@{@"type":@"preview-agent-disconnect",@"agentId":agent[@"id"],@"setupLaneId":lane[@"id"]} mutableCopy];
          else [lane removeObjectForKey:@"disconnectActionPayload"];
        }
      }
      for (NSDictionary* lane in agent[@"setupLanes"]) if ([lane[@"id"] isEqual:agent[@"activeSetupLaneId"] ?: requestedLane]) {
        agent[@"setupStatus"] = lane[@"setupStatus"];
        agent[@"connected"] = @([lane[@"setupStatus"] isEqual:@"configured"]);
      }
    }
  }
  NSMutableArray* profiles = stubSnapshot[@"panes"][@"profiles"][@"profiles"][@"items"];
  if ([type isEqual:@"create-profile"] && [action[@"name"] length]) {
    NSString* profileId = [NSString stringWithFormat:@"preview-profile-%lu",(unsigned long)profiles.count+1];
    while ([profiles filteredArrayUsingPredicate:[NSPredicate predicateWithFormat:@"id == %@",profileId]].count) profileId = [profileId stringByAppendingString:@"-new"];
    [profiles addObject:[@{@"id":profileId,@"name":action[@"name"],@"isDefault":@NO,@"isSelected":@NO,@"colorHex":@"#5B8A8A",@"colorId":@"teal"} mutableCopy]];
  }
  for (NSMutableDictionary* profile in profiles.copy) {
    BOOL matches = [profile[@"id"] isEqual:action[@"profileId"]];
    if ([type isEqual:@"set-default-profile"]) profile[@"isDefault"] = @(matches);
    if (!matches) continue;
    if ([type isEqual:@"rename-profile"] && [action[@"name"] length]) profile[@"name"] = action[@"name"];
    if ([type isEqual:@"delete-profile"] && profiles.count>1) [profiles removeObject:profile];
    if ([type isEqual:@"set-profile-color"]) {
      for (NSDictionary* color in stubSnapshot[@"panes"][@"profiles"][@"profiles"][@"colorOptions"]) if ([color[@"id"] isEqual:action[@"color"]]) { profile[@"colorId"] = color[@"id"]; profile[@"colorHex"] = color[@"hex"]; }
    }
  }
  NSMutableDictionary* spacesData = stubSnapshot[@"panes"][@"spaces"][@"spaces"];
  NSMutableArray* spaces = spacesData[@"items"];
  spacesData[@"profiles"] = [NSMutableArray array];
  for (NSDictionary* profile in profiles) [spacesData[@"profiles"] addObject:@{@"id":profile[@"id"],@"name":profile[@"name"]}];
  if ([type isEqual:@"create-space"] && [action[@"name"] length]) {
    [spaces addObject:[@{@"id":action[@"previewId"] ?: [NSString stringWithFormat:@"preview-space-legacy-%lu",(unsigned long)spaces.count],@"name":action[@"name"],@"profileId":action[@"profileId"],@"colorId":action[@"color"],@"look":action[@"look"] ?: RadiusDefaultLook(@"#7DAFEF"),@"icon":action[@"icon"] ?: @"🌱"} mutableCopy]];
  }
  if ([type isEqual:@"set-space-profile"]) {
    NSDictionary* target = nil;
    for (NSDictionary* profile in profiles) if ([profile[@"id"] isEqual:action[@"profileId"]]) target = profile;
    if (target) for (NSMutableDictionary* space in spaces.copy) if ([space[@"id"] isEqual:action[@"spaceId"]]) {
      NSString* previous = space[@"profileId"]; space[@"profileId"] = target[@"id"];
      BOOL hasPrevious = NO;
      for (NSDictionary* other in spaces) if ([other[@"profileId"] isEqual:previous]) hasPrevious = YES;
      if (!hasPrevious) for (NSDictionary* profile in profiles) if ([profile[@"id"] isEqual:previous]) {
        [spaces addObject:[@{@"id":[NSString stringWithFormat:@"preview-profile-space-%@-%lu",previous,(unsigned long)spaces.count],@"profileId":previous,@"name":profile[@"name"],@"colorId":@"blue",@"tabCount":@0} mutableCopy]];
      }
    }
  }
  if ([type isEqual:@"delete-space"]) {
    for (NSDictionary* space in spaces.copy) if ([space[@"id"] isEqual:action[@"spaceId"]] && [space[@"canDelete"] boolValue]) [spaces removeObject:space];
  }
  for (NSMutableDictionary* space in spaces) {
    if ([type isEqual:@"set-space-download-directory"] && [space[@"id"] isEqual:action[@"spaceId"]]) {
      if ([action[@"directory"] isKindOfClass:NSString.class]) space[@"downloadDirectory"] = action[@"directory"];
      else [space removeObjectForKey:@"downloadDirectory"];
    }
    space[@"defaultDownloadDirectory"] = RowWithId(generalRows,@"default-download-directory")[@"description"] ?: [NSHomeDirectory() stringByAppendingPathComponent:@"Downloads"];
    BOOL canDelete = NO;
    for (NSDictionary* other in spaces) if (![space[@"id"] isEqual:other[@"id"]] && [space[@"profileId"] isEqual:other[@"profileId"]]) canDelete = YES;
    space[@"canDelete"] = @(canDelete);
  }
  if([type isEqual:@"reorder-spaces"]){NSMutableArray* ordered=[NSMutableArray array];for(NSString* id in action[@"spaceIds"])for(NSDictionary* item in spaces)if([item[@"id"]isEqual:id])[ordered addObject:item];if(ordered.count==spaces.count)[spaces setArray:ordered];}
  NSInteger spaceIndex=0;for(NSMutableDictionary* space in spaces){space[@"shortcut"]=++spaceIndex<=9?[NSString stringWithFormat:@"⌃%ld",(long)spaceIndex]:@"";}
  spacesData[@"nextShortcut"]=spaces.count<9?[NSString stringWithFormat:@"⌃%lu",(unsigned long)spaces.count+1]:@"";
  for (NSMutableDictionary* space in spaces.copy) {
    NSDictionary* linked = nil;
    for (NSDictionary* profile in profiles) if ([profile[@"id"] isEqual:space[@"profileId"]]) linked = profile;
    if (!linked) { [spaces removeObject:space]; continue; }
    space[@"profileName"] = linked[@"name"];
    if ([type isEqual:@"update-space"] && [space[@"id"] isEqual:action[@"spaceId"]]) {
      if ([action[@"name"] length]) space[@"name"] = action[@"name"];
      if (action[@"color"]) space[@"colorId"] = action[@"color"];
      if (action[@"look"]) space[@"look"] = action[@"look"];
      if (action[@"icon"]) space[@"icon"] = action[@"icon"];
    }
    for (NSDictionary* color in spacesData[@"colorOptions"]) if ([color[@"id"] isEqual:space[@"colorId"]]) space[@"colorHex"] = color[@"hex"];
    if ([space[@"look"][@"colors"] count]) space[@"colorHex"]=space[@"look"][@"colors"][0][@"hex"];
  }
  for (NSMutableDictionary* command in stubSnapshot[@"panes"][@"shortcuts"][@"shortcuts"][@"commands"]) {
    BOOL resetAll = [type isEqual:@"reset-all-keybindings"];
    if (!resetAll && ![command[@"id"] isEqual:action[@"commandId"]]) continue;
    if ([type isEqual:@"set-keybinding-conflict-policy"]) command[@"conflictPolicy"] = action[@"policy"];
    if (resetAll || [type isEqual:@"reset-keybinding"] || [type isEqual:@"set-keybinding"]) {
      id accelerator = [type isEqual:@"set-keybinding"] ? action[@"accelerator"] : command[@"defaultAccelerator"];
      command[@"accelerator"] = accelerator ?: NSNull.null;
      NSString* display = NativeString(accelerator,@"");
      for (NSArray* pair in @[@[@"CommandOrControl+",@"⌘"],@[@"Command+",@"⌘"],@[@"Control+",@"⌃"],@[@"Alt+",@"⌥"],@[@"Shift+",@"⇧"]]) display = [display stringByReplacingOccurrencesOfString:pair[0] withString:pair[1]];
      command[@"display"] = display; command[@"normalizedAccelerator"] = accelerator ?: NSNull.null;
    }
  }
  if ([action[@"key"] isEqual:@"themePreference"]) {
    NSString* theme = NativeString(action[@"value"], @"system");
    stubSnapshot[@"appearance"] = theme;
    stubSnapshot[@"resolvedAppearance"] = [theme isEqual:@"system"]
                                            ? (SettingsAppearanceIsDark(NSApp.effectiveAppearance) ? @"dark" : @"light")
                                            : theme;
  }
}

static void SaveState(void) {
  if (!stubController || !stubStatePath) return;
  [stubController saveSettingsRoute];
  NSString* state = JsonString(@{
    @"actions" : stubActions ?: @[],
    @"pane" : stubController.selectedPaneId ?: @"account",
    @"navigationHistory":stubController.navigationHistory ?: @[],
    @"navigationIndex":@(stubController.navigationIndex),
    @"search" : stubController.settingsSidebar.searchField.stringValue ?: @"",
    @"shortcutSearch":stubController.shortcutSearchQuery ?: @"",
    @"shortcutCategory":stubController.selectedShortcutCategory ?: @"all",
    @"shortcutCommand":stubController.selectedShortcutCommandId ?: @"",
    @"frame" : NSStringFromRect(stubController.window.frame),
    @"layout" : @{@"scrollerStyle":@(stubController.scrollView.scrollerStyle),
      @"scrollFrame":NSStringFromRect(stubController.scrollView.frame),
      @"clipFrame":NSStringFromRect(stubController.scrollView.contentView.frame),
      @"pageFrame":NSStringFromRect(stubController.paneContainer.frame)},
  });
  if (![state isEqual:lastSavedState]) {
    [state writeToFile:stubStatePath atomically:YES encoding:NSUTF8StringEncoding error:nil];
    lastSavedState = state;
    [JsonString(StubViewGeometry(stubController.window.contentView))
      writeToFile:[stubStatePath.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"layout.json"]
      atomically:YES encoding:NSUTF8StringEncoding error:nil];
  }
}

static void RenderFixture(void) {
  stubController.snapshot = ParseSnapshotJson(JsonString(stubSnapshot));
  [stubController applyAppearanceFromSnapshot];
  [stubController rebuildToolbar];
  [stubController rebuildPaneContent];
}

static BOOL StubContainsLabel(NSView* view, NSString* label) {
  if ([view isKindOfClass:NSTextField.class] && [[(NSTextField*)view stringValue] isEqual:label]) return YES;
  for (NSView* child in view.subviews) if (StubContainsLabel(child,label)) return YES;
  return NO;
}

static void StubAction(NSString* json) {
  NSDictionary* action = ParseSnapshotJson(json);
  if (!action) return;
  if ([action[@"type"] isEqual:@"create-space"] && !action[@"previewId"]) {
    NSMutableDictionary* stable=[action mutableCopy];stable[@"previewId"]=[@"preview-space-" stringByAppendingString:NSUUID.UUID.UUIDString];action=stable;
  }
  if ([action[@"type"] isEqual:@"select-section"]) {
    SaveState();
    return;
  }
  if ([action[@"type"] isEqual:@"preview-agent-action"] && action[@"apiKey"]) {
    if (![[action[@"apiKey"] stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] length]) return;
    // Only the simulated connected state is retained, never the entered key.
    NSMutableDictionary* redacted = [action mutableCopy]; [redacted removeObjectForKey:@"apiKey"];
    action = redacted; json = JsonString(action);
  }
  NSLog(@"[settings stub] %@", json);
  if ([action[@"type"] isEqual:@"import-chrome-profile"]) {
    // Exercise the production chooser with synthetic profiles. No browser
    // discovery, credentials, or destination data is accessed by the stub.
    NSMutableArray* cards=[NSMutableArray array];
    for (NSString* browser in @[@"chrome",@"firefox"]) {
      [cards addObject:@{@"browser":browser,@"browserName":[browser capitalizedString],@"profileCount":@1,@"colorHex":@0x4285F4,
        @"profiles":@[@{@"id":[@"preview-import-" stringByAppendingString:browser],@"name":@"Personal",@"detail":@"Preview profile"}],
        @"importItems":@[@{@"id":@"bookmarks",@"label":@"Bookmarks",@"symbolName":@"bookmark"},@{@"id":@"history",@"label":@"History",@"symbolName":@"clock"}]}];
    }
    NSDictionary* result=[stubController showBrowserImportDialogWithData:@{@"browserCards":cards,@"profileCount":@2,@"targetAppName":@"Radius Preview"}];
    [stubController.browserImportPanel orderOut:nil];stubController.browserImportPanel=nil;stubController.browserImportDialogHelper=nil;
    if ([result[@"confirmed"] boolValue]) {
      for (NSString* identifier in result[@"selectedProfileIds"]) {
        for (NSDictionary* card in cards) for (NSDictionary* profile in card[@"profiles"]) if ([profile[@"id"] isEqual:identifier]) {
          StubAction(JsonString(@{@"type":@"create-profile",@"name":[NSString stringWithFormat:@"%@ — %@",card[@"browserName"],profile[@"name"]]}));
        }
      }
    }
    [stubController.window makeKeyAndOrderFront:nil];return;
  }
  if ([action[@"type"] isEqual:@"preview-color-editor"]) {
    NSViewController* content = [[NSViewController alloc] init];
    content.view = [[RadiusSettingsColorEditor alloc] initWithFrame:NSMakeRect(0,0,280,330)];
    stubColorEditor = [[RadiusSettingsPopover alloc] init]; stubColorEditor.contentViewController = content; stubColorEditor.contentSize = content.view.frame.size;
    ((RadiusSettingsColorEditor*)content.view).onSizeChange=^(NSSize size){stubColorEditor.contentSize=size;};
    [stubColorEditor showRelativeToRect:NSMakeRect(400,160,20,20) ofView:stubController.paneContainer preferredEdge:NSMaxYEdge]; return;
  }
  if ([action[@"type"] isEqual:@"preview-select-pane"]) {
    [stubController selectPane:action[@"paneId"] emitAction:YES]; return;
  }
  if ([action[@"type"] isEqual:@"preview-create-profile"]) {
    [stubController showCreateProfileSheet:nil]; return;
  }
  if ([action[@"type"] isEqual:@"preview-show-question"]) {
    [stubQuestion dismissCard];
    stubQuestion = [[RadiusSettingsQuestionPanel alloc] initWithTitle:@"Name this item" message:@"This dialog uses the shared settings card and input controls." placeholder:@"Name" confirm:@"Save"];
    [stubQuestion presentInWindow:stubController.window];
    [stubQuestion makeFirstResponder:stubQuestion.input]; return;
  }
  if ([action[@"type"] isEqual:@"preview-form-sheet"]) {
    stubForm = [[RadiusSettingsFormSheet alloc] initWithTitle:@"Fonts" size:NSMakeSize(460,432)];
    NSMutableArray* rows = [NSMutableArray array];
    for (NSString* label in @[@"Font size",@"Standard font",@"Serif font",@"Sans-serif font",@"Fixed-width font",@"Minimum font size"]) {
      NSArray* names = [label containsString:@"size"] ? @[@"Default",@"12 px",@"14 px",@"16 px",@"18 px"] : @[@"Default",@"Arial",@"Courier",@"Georgia",@"Helvetica",@"Menlo",@"Monaco",@"Palatino",@"Times",@"Verdana"];
      NSMutableArray* options = [NSMutableArray array];
      for (NSString* name in names) [options addObject:@{@"label":name,@"actionPayload":@{@"type":@"preview-font",@"font":name}}];
      [rows addObject:@{@"label":label,@"menuOptions":options}];
    }
    [rows addObject:@{@"kind":@"note",@"label":@"For pages and text fields. Sites can set their own fonts and sizes; the minimum size applies to all text."}];
    FlippedView* original = stubController.paneContainer; stubController.paneContainer = stubForm.body;
    [stubController renderRowsPane:@{@"rows":rows}]; stubController.paneContainer = original;
    [stubForm presentInWindow:stubController.window]; return;
  }
  if ([action[@"type"] isEqual:@"browser-sync"] || ([action[@"type"] isEqual:@"connect-workos-auth"] && [stubController.selectedPaneId isEqual:@"sync"])) {
    [stubActions addObject:action]; ApplyFixtureAction(action); RenderFixture(); SaveState(); return;
  }
  if ([@[@"preview-agent-action",@"preview-agent-disconnect",@"set-default-chat-agent",@"set-harness-active-setup-lane"] containsObject:action[@"type"]]) {
    [stubActions addObject:action]; ApplyFixtureAction(action); RenderFixture(); SaveState(); return;
  }
  // Profile actions affect only the in-memory fixture and replay log.
  if ([@[@"check-for-updates",@"set-update-channel",@"set-default-download-directory",@"set-ask-download-location",@"set-space-profile",@"delete-space",@"set-space-download-directory",@"create-space",@"update-space",@"reorder-spaces",@"set-keybinding",@"reset-keybinding",@"reset-all-keybindings",@"set-keybinding-conflict-policy",@"create-profile",@"rename-profile",@"delete-profile",@"set-default-profile",@"set-profile-color"] containsObject:action[@"type"]]) {
    [stubActions addObject:action];
    ApplyFixtureAction(action);
    RenderFixture();
    if ([action[@"type"] isEqual:@"check-for-updates"]) [stubController showUpToDateToast];
    SaveState();
    return;
  }
  // Sign-in, URLs, updates and other external operations only log.
  if (action[@"key"] && action[@"value"]) {
    // Coalesce preference changes so long styling sessions stay bounded.
    NSIndexSet* previous = [stubActions indexesOfObjectsPassingTest:^BOOL(id item, NSUInteger idx, BOOL* stop) {
      return SamePreference(item, action);
    }];
    [stubActions removeObjectsAtIndexes:previous];
    [stubActions addObject:action];
    ApplyFixtureAction(action);
    // Exercise the production snapshot path, including in-place theme updates.
    [stubController updateWithSnapshotJson:JsonString(stubSnapshot)];
  }
  SaveState();
}

@interface SettingsStubDelegate : NSObject <NSApplicationDelegate>
@end
@implementation SettingsStubDelegate
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)application {
  return YES;
}
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication*)application {
  SaveState();
  return NSTerminateNow;
}
- (void)setTheme:(NSMenuItem*)sender {
  StubAction(JsonString(@{@"type" : @"update-preference", @"key" : @"themePreference", @"value" : sender.representedObject}));
}
- (void)resetFixture:(id)sender {
  NSMutableDictionary* fresh = ReadObject(stubFixturePath);
  if (!fresh) return;
  stubSnapshot = fresh;
  [(RadiusPasswordPreviewController*)stubController resetPasswordScenario:@"standard"];
  [stubActions removeAllObjects];
  RenderFixture();
  SaveState();
}
@end

int main(int argc, char** argv) {
  @autoreleasepool {
    // Pure Foundation checks: no NSApplication, windows, displays, or files.
    if (argc == 2 && strcmp(argv[1], "--password-model-checks") == 0)
      return RunPasswordPreviewModelChecks() || RunPasswordImportModelChecks();
    if (argc != 6) {
      fprintf(stderr, "Use pnpm dev:settings to launch this host.\n");
      return 2;
    }
    [NSApplication sharedApplication];
    stubFixturePath = [NSString stringWithUTF8String:argv[1]];
    stubStatePath = [NSString stringWithUTF8String:argv[2]];
    stubSnapshot = ReadObject(stubFixturePath);
    if (!SnapshotPanes(stubSnapshot).count) {
      fprintf(stderr, "Invalid settings fixture\n");
      return 1;
    }
    NSDictionary* state = ReadObject(stubStatePath);
    stubActions = [NativeArray(state[@"actions"]) mutableCopy] ?: [NSMutableArray array];
    for (NSDictionary* action in stubActions) ApplyFixtureAction(action);
    NSString* theme = [NSString stringWithUTF8String:argv[4]];
    if (theme.length > 0 && !state) {
      NSDictionary* initialTheme = @{@"type" : @"update-preference", @"key" : @"themePreference", @"value" : theme};
      [stubActions addObject:initialTheme];
      ApplyFixtureAction(initialTheme);
    }
    stubController = [[RadiusPasswordPreviewController alloc] init];
    NSString* pane = NativeString(state[@"pane"], [NSString stringWithUTF8String:argv[3]]);
    stubController.selectedPaneId = SnapshotPane(stubSnapshot, pane) ? pane : @"account";
    stubController.settingsSidebar.searchField.stringValue = NativeString(state[@"search"], @"");
    stubController.shortcutSearchQuery = NativeString(state[@"shortcutSearch"],@"");
    stubController.selectedShortcutCategory = NativeString(state[@"shortcutCategory"],@"all");
    stubController.selectedShortcutCommandId = NativeString(state[@"shortcutCommand"],@"");
    RenderFixture();
    NSArray* history = NativeArray(state[@"navigationHistory"]);
    NSUInteger historyIndex = [state[@"navigationIndex"] unsignedIntegerValue];
    BOOL validHistory = history.count > 0 && historyIndex < history.count;
    for (id route in history) if (![route isKindOfClass:NSDictionary.class] || !SnapshotPane(stubSnapshot,route[@"paneId"])) validHistory = NO;
    if (validHistory) {
      stubController.navigationHistory = [history mutableCopy]; stubController.navigationIndex = historyIndex;
      [stubController applySettingsRoute:history[historyIndex]];
    }

    if (strcmp(argv[5], "password-check") == 0)
      return RunPasswordPreviewHarnessChecks((RadiusPasswordPreviewController*)stubController) || RunPasswordImportHarnessChecks((RadiusPasswordPreviewController*)stubController);

    if (strcmp(argv[5], "check") == 0) {
      if (RunPasswordPreviewModelChecks() || RunPasswordImportModelChecks() || RunPasswordPreviewHarnessChecks((RadiusPasswordPreviewController*)stubController) || RunPasswordImportHarnessChecks((RadiusPasswordPreviewController*)stubController)) return 1;
      for (NSDictionary* item in SnapshotToolbarItems(stubSnapshot)) {
        [stubController selectPane:item[@"paneId"] emitAction:NO];
      }
      [stubController selectPane:@"chat" emitAction:NO];
      NSDictionary* agent = [stubController selectedChatAgentForPane:stubSnapshot[@"panes"][@"chat"]];
      if (agent) {
        [stubController visitSettingsRoute:@{@"paneId":@"chat",@"agentId":NativeString(agent[@"id"],@"")}];
        if (!StubContainsLabel(stubController.chatDetailContainer,NativeString(agent[@"label"],@"Agent"))) return 1;
        [stubController settingsGoBack:nil];
        if (stubController.showingChatDetail) return 1;
      }
      for (NSString* agentId in @[@"codex", @"claude-code", @"cursor"]) {
        NSDictionary* item = [stubController chatAgentWithId:agentId inPane:stubSnapshot[@"panes"][@"chat"]];
        if (!item) return 1;
        [stubController visitSettingsRoute:@{@"paneId":@"chat",@"agentId":agentId}];
        if (StubContainsLabel(stubController.chatDetailContainer,@"Needs setup")) return 1;
        if ([agentId isEqual:@"cursor"]) continue;
        NSMutableDictionary* controls = [NSMutableDictionary dictionary];
        RadiusSettingsCollectSegmentControls(stubController.chatDetailContainer,controls);
        NSSegmentedControl* methods = controls[[@"chat-auth-method-" stringByAppendingString:agentId]];
        if (methods.segmentCount != 2 || ![methods labelForSegment:0].length) return 1;
        NSString* cliStatus = [item[@"setupLanes"][0][@"setupStatus"] copy];
        methods.selectedSegment = 1; [NSApp sendAction:methods.action to:methods.target from:methods];
        NSString* apiLane = item[@"setupLanes"][1][@"id"];
        if (![item[@"activeSetupLaneId"] isEqual:apiLane] || [item[@"connected"] boolValue]) return 1;
        StubAction(JsonString(@{@"type":@"preview-agent-action",@"agentId":agentId,@"setupLaneId":apiLane,@"apiKey":@"fixture-only-test-key"}));
        if (![item[@"connected"] boolValue] || ![item[@"setupLanes"][0][@"setupStatus"] isEqual:cliStatus]) return 1;
        if (stubActions.lastObject[@"apiKey"]) return 1;
        StubAction(JsonString(@{@"type":@"preview-agent-disconnect",@"agentId":agentId,@"setupLaneId":apiLane}));
        if ([item[@"connected"] boolValue]) return 1;
        StubAction(JsonString(@{@"type":@"set-harness-active-setup-lane",@"harnessId":agentId,@"setupLaneId":item[@"setupLanes"][0][@"id"]}));
        if ([item[@"connected"] boolValue] != [cliStatus isEqual:@"configured"]) return 1;
      }
      [stubController selectPane:SnapshotPane(stubSnapshot,@"appearance") ? @"appearance" : @"account" emitAction:NO];
      NSSegmentedControl* picker = stubController.appearancePicker;
      if (!picker || picker.segmentCount != 3) return 1;
      [stubController selectAppearancePreference:@"dark"];
      [NSApp sendAction:picker.action to:picker.target from:picker];
      if (!SettingsViewUsesDarkAppearance(stubController.paneContainer)) return 1;
      picker = stubController.appearancePicker;
      [stubController updateAppearanceWithJson:@"{\"preference\":\"light\",\"resolvedTheme\":\"light\"}"];
      NSArray* payloads = objc_getAssociatedObject(picker, kSegmentPayloadsKey);
      if (stubController.appearancePicker != picker || picker.selectedSegment < 0 ||
          ![payloads[picker.selectedSegment][@"value"] isEqual:@"light"]) return 1;
      StubAction(@"{\"type\":\"update-content-blocking-preference\",\"key\":\"enabled\",\"value\":false}");
      if ([RowWithId(stubSnapshot[@"panes"][@"privacy"][@"rows"], @"enable-content-blocking")[@"checkboxValue"] boolValue]) return 1;
      NSMutableArray* profiles = stubSnapshot[@"panes"][@"profiles"][@"profiles"][@"items"];
      NSMutableArray* spaces = stubSnapshot[@"panes"][@"spaces"][@"spaces"][@"items"];
      NSUInteger spaceCount = spaces.count;
      ApplyFixtureAction(@{@"type":@"create-space",@"name":@"New Space",@"profileId":profiles.firstObject[@"id"],@"color":@"blue"});
      if (spaces.count != spaceCount+1) return 1;
      NSDictionary* space = spaces.lastObject;
      ApplyFixtureAction(@{@"type":@"update-space",@"spaceId":space[@"id"],@"name":@"Renamed Space",@"color":@"purple"});
      if (![space[@"name"] isEqual:@"Renamed Space"] || ![space[@"colorId"] isEqual:@"purple"]) return 1;
      ApplyFixtureAction(@{@"type":@"set-space-download-directory",@"spaceId":space[@"id"],@"directory":@"/tmp/fixture-downloads"});
      if (![space[@"downloadDirectory"] isEqual:@"/tmp/fixture-downloads"]) return 1;
      ApplyFixtureAction(@{@"type":@"set-space-download-directory",@"spaceId":space[@"id"],@"directory":NSNull.null});
      if (space[@"downloadDirectory"]) return 1;
      ApplyFixtureAction(@{@"type":@"delete-space",@"spaceId":space[@"id"]});
      if (spaces.count != spaceCount || [spaces containsObject:space]) return 1;
      NSDictionary* movedSpace = spaces.firstObject;
      if (profiles.count > 1 && movedSpace) {
        NSString* originalProfile = movedSpace[@"profileId"];
        ApplyFixtureAction(@{@"type":@"set-space-profile",@"spaceId":movedSpace[@"id"],@"profileId":profiles.lastObject[@"id"]});
        if (![movedSpace[@"profileId"] isEqual:profiles.lastObject[@"id"]]) return 1;
        ApplyFixtureAction(@{@"type":@"set-space-profile",@"spaceId":movedSpace[@"id"],@"profileId":originalProfile});
      }
      NSUInteger count = profiles.count;
      ApplyFixtureAction(@{@"type":@"create-profile",@"name":@"Fixture check"});
      NSDictionary* created = profiles.lastObject;
      if (profiles.count != count+1) return 1;
      ApplyFixtureAction(@{@"type":@"rename-profile",@"profileId":created[@"id"],@"name":@"Renamed fixture"});
      if (![created[@"name"] isEqual:@"Renamed fixture"]) return 1;
      ApplyFixtureAction(@{@"type":@"delete-profile",@"profileId":created[@"id"]});
      if (profiles.count != count) return 1;
      NSDictionary* command = [stubSnapshot[@"panes"][@"shortcuts"][@"shortcuts"][@"commands"] firstObject];
      if (command) {
        ApplyFixtureAction(@{@"type":@"set-keybinding",@"commandId":command[@"id"],@"accelerator":@"Command+Shift+K"});
        if (![command[@"display"] isEqual:@"⌘⇧K"]) return 1;
        ApplyFixtureAction(@{@"type":@"reset-keybinding",@"commandId":command[@"id"]});
        if (![command[@"accelerator"] isEqual:command[@"defaultAccelerator"]]) return 1;
      }
      [stubController selectPane:@"sync" emitAction:NO];
      ApplyFixtureAction(@{@"type":@"browser-sync",@"operation":@"create"}); RenderFixture();
      if (![stubSnapshot[@"panes"][@"sync"][@"sync"][@"enabled"] boolValue]) return 1;
      ApplyFixtureAction(@{@"type":@"browser-sync",@"operation":@"pause"}); RenderFixture();
      if ([stubSnapshot[@"panes"][@"sync"][@"sync"][@"enabled"] boolValue]) return 1;
      NSLog(@"[settings stub] PASS: all fixture panes render; appearance, toggles, profile lifecycle and shortcut recording/reset update locally");
      return 0;
    }

    BOOL isolated = getenv("CODEX_VIRTUAL_DISPLAY_ID") != NULL;
    [NSApp setActivationPolicy:isolated ? NSApplicationActivationPolicyAccessory : NSApplicationActivationPolicyRegular];
    SettingsStubDelegate* delegate = [[SettingsStubDelegate alloc] init];
    NSApp.delegate = delegate;
    NSMenu* menu = [[NSMenu alloc] init];
    NSMenuItem* appItem = [[NSMenuItem alloc] init];
    NSMenu* appMenu = [[NSMenu alloc] initWithTitle:@"Settings Stub"];
    [appMenu addItemWithTitle:@"Quit Settings Stub" action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = appMenu;
    [menu addItem:appItem];
    NSMenuItem* editItem = [[NSMenuItem alloc] init];
    NSMenu* editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [editMenu addItem:NSMenuItem.separatorItem];
    [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = editMenu;
    [menu addItem:editItem];
    NSMenuItem* previewItem = [[NSMenuItem alloc] init];
    NSMenu* previewMenu = [[NSMenu alloc] initWithTitle:@"Preview"];
    for (NSString* choice in @[ @"light", @"dark", @"system" ]) {
      NSMenuItem* item = [previewMenu addItemWithTitle:choice.capitalizedString action:@selector(setTheme:) keyEquivalent:@""];
      item.target = delegate;
      item.representedObject = choice;
    }
    [previewMenu addItem:NSMenuItem.separatorItem];
    NSMenuItem* reset = [previewMenu addItemWithTitle:@"Reset Fixture" action:@selector(resetFixture:) keyEquivalent:@"r"];
    reset.target = delegate;
    previewItem.submenu = previewMenu;
    [menu addItem:previewItem];
    NSApp.mainMenu = menu;

    [stubController.window center];
    NSRect savedFrame = NSRectFromString(NativeString(state[@"frame"], @""));
    for (NSScreen* screen in NSScreen.screens) {
      if (savedFrame.size.width > 0 && NSContainsRect(screen.visibleFrame, savedFrame)) {
        [stubController.window setFrameOrigin:savedFrame.origin];
        break;
      }
    }
    if (isolated) {
      unsigned int displayId = (unsigned int)strtoul(getenv("CODEX_VIRTUAL_DISPLAY_ID"), NULL, 10);
      NSScreen* display = nil;
      for (NSScreen* candidate in NSScreen.screens) {
        if ([candidate.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == displayId) display = candidate;
      }
      if (!display) return 1;
      [stubController.window setFrameOrigin:NSMakePoint(NSMinX(display.frame) + 40, NSMaxY(display.frame) - stubController.window.frame.size.height - 40)];
      if (!NSContainsRect(display.frame, stubController.window.frame)) return 1;
      [stubController.window orderFront:nil];
    } else {
      [stubController.window makeKeyAndOrderFront:nil];
      [NSApp activateIgnoringOtherApps:YES];
    }
    [NSTimer scheduledTimerWithTimeInterval:0.25 repeats:YES block:^(NSTimer* timer) { SaveState(); }];
    NSLog(@"[settings stub] Ready — real AppKit settings, fixture data only");
    [NSApp run];
  }
}

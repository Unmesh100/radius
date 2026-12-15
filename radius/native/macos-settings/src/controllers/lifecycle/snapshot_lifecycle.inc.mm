#pragma mark - Snapshot Lifecycle

- (void)applyAppearanceFromSnapshot {
  NSString* appearance = NativeString(
    DictionaryValue(self.snapshot, @"resolvedAppearance"),
    NativeString(DictionaryValue(self.snapshot, @"appearance"), @"light"));
  if ([appearance isEqualToString:@"dark"]) {
    self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
  } else {
    self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
  }
}

- (BOOL)updateAppearanceWithJson:(NSString*)appearanceJson {
  @try {
    NSDictionary* appearance = ParseSnapshotJson(appearanceJson);
    if (!appearance) return NO;
    NSString* preference = NativeString(DictionaryValue(appearance, @"preference"), @"system");
    NSString* resolvedTheme = NativeString(DictionaryValue(appearance, @"resolvedTheme"), @"light");

    NSMutableDictionary* nextSnapshot = [self.snapshot mutableCopy];
    if (!nextSnapshot) return NO;
    nextSnapshot[@"appearance"] = preference;
    nextSnapshot[@"resolvedAppearance"] = resolvedTheme;

    NSMutableDictionary* panes = [NativeDictionary(DictionaryValue(nextSnapshot, @"panes")) mutableCopy];
    for (NSString* paneId in panes.allKeys) {
      NSMutableDictionary* settingsPane = [NativeDictionary(DictionaryValue(panes, paneId)) mutableCopy];
      NSArray* rows = NativeArray(DictionaryValue(settingsPane, @"rows"));
      if (panes && settingsPane && rows) {
        NSMutableArray* nextRows = [NSMutableArray arrayWithCapacity:rows.count];
        for (NSDictionary* row in rows) {
          if (![NativeString(DictionaryValue(row, @"id"), @"") isEqualToString:@"theme-preference"]) {
            [nextRows addObject:row];
            continue;
          }
          NSMutableDictionary* nextRow = [row mutableCopy];
          nextRow[@"value"] = [preference isEqualToString:@"dark"]
            ? @"Dark"
            : [preference isEqualToString:@"light"] ? @"Light" : @"System";
          NSString* optionsKey = row[@"segmentOptions"] ? @"segmentOptions" : @"menuOptions";
          NSArray* menuOptions = NativeArray(DictionaryValue(row, optionsKey));
          if (menuOptions) {
            NSMutableArray* nextOptions = [NSMutableArray arrayWithCapacity:menuOptions.count];
            for (NSDictionary* option in menuOptions) {
              NSMutableDictionary* nextOption = [option mutableCopy];
              NSString* optionId = NativeString(DictionaryValue(option, @"id"), @"");
              nextOption[@"selected"] = @([optionId isEqualToString:preference]);
              [nextOptions addObject:nextOption];
            }
            nextRow[optionsKey] = nextOptions;
          }
          [nextRows addObject:nextRow];
        }
        settingsPane[@"rows"] = nextRows;
        panes[paneId] = settingsPane;
        nextSnapshot[@"panes"] = panes;
      }
    }

    self.snapshot = nextSnapshot;
    [self applyAppearanceFromSnapshot];
    [self selectAppearancePreference:preference];
    [self refreshAccountAppearanceSurfaces];
    return YES;
  } @catch (NSException* exception) {
    NSLog(@"[macos-settings] updateAppearanceWithJson exception: %@ %@", exception.name, exception.reason);
    return NO;
  }
}

- (BOOL)showWithSnapshotJson:(NSString*)snapshotJson {
  NSDictionary* snapshot = ParseSnapshotJson(snapshotJson);
  if (!snapshot) return NO;

  self.shortcutReference = [snapshot[@"metadata"][@"shortcutReference"] boolValue];
  if (self.shortcutReference) {
    // Reopening from Help while already here must not replace the browser
    // responder with Settings' field editor.
    if (NSApp.keyWindow && NSApp.keyWindow != self.window) {
      self.shortcutReturnWindow = NSApp.keyWindow;
      self.shortcutReturnResponder = NSApp.keyWindow.firstResponder;
    }
    self.shortcutSearchQuery = @"";
    self.selectedShortcutCategory = @"all";
  } else {
    self.shortcutReturnWindow = nil;
    self.shortcutReturnResponder = nil;
  }
  self.snapshot = snapshot;
  self.selectedPaneId = NativeString(DictionaryValue(snapshot, @"selectedPaneId"), @"account");
  self.selectedProfileId = NativeString(DictionaryValue(DictionaryValue(snapshot, @"metadata"), @"profileId"), @"");
  self.profileSelectionCleared = NO;
  [self applyAppearanceFromSnapshot];
  [self rebuildToolbar];
  [self rebuildPaneContent];
  [self.window center];
  RadiusAgentApplyWindowPlacement(self.window);
  RadiusAgentActivateApp();
  [self showWindow:nil];
  [self.window makeKeyAndOrderFront:nil];
  if (self.shortcutReference) {
    [self.scrollView.contentView scrollToPoint:NSMakePoint(0, -[self settingsContentTopInset])];
    [self.window makeFirstResponder:self.shortcutSearchField];
  }
  if ([DictionaryValue(DictionaryValue(snapshot, @"metadata"), @"createProfile") boolValue]) {
    [self showCreateProfileSheet:nil];
  }
  NSDictionary* metadata = NativeDictionary(snapshot[@"metadata"]);
  NSString* spaceId = NativeString(metadata[@"spaceId"], @"");
  if (spaceId.length) {
    [self visitSettingsRoute:@{@"paneId":@"spaces", @"spaceId":spaceId}];
    NSString* editor = NativeString(metadata[@"spaceEditor"], @"");
    if ([editor isEqual:@"rename"]) { [self.window makeFirstResponder:self.spaceNameField]; [self.spaceNameField selectText:nil]; }
    else if ([editor isEqual:@"theme"] && self.spaceLookAnchor) [self showSpaceColorMenu:self.spaceLookAnchor];
    else if ([editor isEqual:@"icon"]) {
      for (NSView* view in self.paneContainer.subviews) {
        if ([view isKindOfClass:RadiusSettingsSpaceIconButton.class]) { [self showSpaceIconPicker:view]; break; }
      }
    }
  }
  return YES;
}

// Compare the pane contract while ignoring interactive-control selections.
// Structural changes still rebuild; preference acknowledgements keep live glass.
- (NSDictionary*)segmentedStructureForPane:(NSDictionary*)pane {
  if (!pane) return nil;
  NSMutableDictionary* result=[pane mutableCopy];NSMutableArray* rows=[NSMutableArray array];
  for (NSDictionary* row in NativeArray(pane[@"rows"]) ?: @[]) {
    // Privacy derives the child switches' availability from this value while
    // rendering. It is structural, not a value-only acknowledgement.
    if ([pane[@"id"] isEqual:@"privacy"] && [row[@"id"] isEqual:@"enable-content-blocking"]) {
      [rows addObject:row];
      continue;
    }
    if ([row[@"checkboxValue"] isKindOfClass:NSNumber.class] || [row[@"toggleValue"] isKindOfClass:NSNumber.class]) {
      NSMutableDictionary* checkbox = [row mutableCopy];
      [checkbox removeObjectForKey:@"checkboxValue"];
      [checkbox removeObjectForKey:@"toggleValue"];
      NSMutableDictionary* action = [NativeDictionary(row[@"actionPayload"]) mutableCopy];
      [action removeObjectForKey:@"value"];
      if ([action[@"type"] isEqual:@"set-update-channel"]) [action removeObjectForKey:@"channel"];
      if ([action[@"type"] isEqual:@"browser-sync"]) [action removeObjectForKey:@"enabled"];
      if (action) checkbox[@"actionPayload"] = action;
      [rows addObject:checkbox];
      continue;
    }
    if (!NativeArray(row[@"segmentOptions"]).count) { [rows addObject:row]; continue; }
    NSMutableDictionary* theme=[row mutableCopy];[theme removeObjectForKey:@"value"];
    NSMutableArray* options=[NSMutableArray array];
    for (NSDictionary* option in NativeArray(row[@"segmentOptions"]) ?: @[]) {
      NSMutableDictionary* copy=[option mutableCopy];[copy removeObjectForKey:@"selected"];[options addObject:copy];
    }
    theme[@"segmentOptions"]=options;[rows addObject:theme];
  }
  result[@"rows"]=rows;return result;
}

- (BOOL)updateSegmentedRowsInPlace:(NSDictionary*)pane {
  NSMutableDictionary* selections = [NSMutableDictionary dictionary];
  for (NSDictionary* row in NativeArray(pane[@"rows"]) ?: @[]) {
    NSArray* options = NativeArray(row[@"segmentOptions"]);
    if (!options.count) continue;
    NSInteger selected = -1, index = 0;
    for (NSDictionary* option in options) {
      if (!NativeString(option[@"label"],@"").length) continue;
      if (selected < 0 && [option[@"selected"] boolValue]) selected = index;
      index++;
    }
    NSString* identifier = [NSString stringWithFormat:@"%@:%@",self.selectedPaneId ?: @"rows",row[@"id"] ?: row[@"label"]];
    selections[identifier] = @(selected);
  }
  if (!selections.count) return NO;
  NSMutableDictionary* controls = [NSMutableDictionary dictionary];
  RadiusSettingsCollectSegmentControls(self.paneContainer,controls);
  // Only consume an acknowledgement if every affected control is on this page.
  // Detail pages and unsupported row layouts follow the normal rebuild path.
  for (NSString* identifier in selections) if (!controls[identifier]) return NO;
  for (NSString* identifier in selections) {
    NSSegmentedControl* control = controls[identifier];
    NSInteger selected = [selections[identifier] integerValue];
    if (control.selectedSegment != selected) control.selectedSegment = selected;
  }
  return YES;
}

- (BOOL)updateCheckboxRowsInPlace:(NSDictionary*)pane {
  NSMutableDictionary<NSString*, NSSwitch*>* controls = [NSMutableDictionary dictionary];
  NSMutableArray<NSView*>* pending = [NSMutableArray arrayWithObject:self.paneContainer];
  while (pending.count) {
    NSView* view = pending.lastObject;
    [pending removeLastObject];
    if ([view isKindOfClass:NSSwitch.class] && view.identifier.length) controls[view.identifier] = (NSSwitch*)view;
    [pending addObjectsFromArray:view.subviews];
  }
  NSMutableDictionary* rows = [NSMutableDictionary dictionary];
  for (NSDictionary* row in NativeArray(pane[@"rows"]) ?: @[]) {
    if (![row[@"checkboxValue"] isKindOfClass:NSNumber.class] && ![row[@"toggleValue"] isKindOfClass:NSNumber.class]) continue;
    NSString* identifier = [NSString stringWithFormat:@"%@:%@", self.selectedPaneId ?: @"rows", row[@"id"] ?: row[@"label"]];
    if (!controls[identifier]) return NO;
    rows[identifier] = row;
  }
  for (NSString* identifier in rows) {
    NSSwitch* control = controls[identifier];
    NSDictionary* row = rows[identifier];
    NSControlStateValue state = [row[@"checkboxValue"] ?: row[@"toggleValue"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
    // Do not restart an in-flight native switch animation for an identical ack.
    // NSSwitch continues to own keyboard/VoiceOver and Reduced Motion behavior.
    if (control.state != state) control.state = state;
    objc_setAssociatedObject(control, kActionPayloadKey, row[@"actionPayload"], OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  return rows.count > 0;
}

- (BOOL)updateWithSnapshotJson:(NSString*)snapshotJson {
  @try {
    NSDictionary* snapshot = ParseSnapshotJson(snapshotJson);
    if (!snapshot) return NO;

    NSArray* nextIcons=NativeArray(SnapshotPane(snapshot,@"appearance")[@"tabs"][@"appIconOptions"]);
    BOOL retainAppIcons=self.showingAppIcons && self.appIconPicker && nextIcons.count && [self.selectedPaneId isEqual:@"appearance"];
    BOOL retainAppearance=[self.selectedPaneId isEqual:@"appearance"] && self.appearancePicker &&
      [[self segmentedStructureForPane:SnapshotPane(self.snapshot,@"appearance")]
        isEqual:[self segmentedStructureForPane:SnapshotPane(snapshot,@"appearance")]];
    BOOL retainShortcuts = [self.selectedPaneId isEqual:@"shortcuts"] &&
                           [SnapshotPane(self.snapshot, @"shortcuts") isEqual:SnapshotPane(snapshot, @"shortcuts")];
    BOOL restoreShortcutSearch = [self.selectedPaneId isEqual:@"shortcuts"] && self.shortcutSearchField.currentEditor &&
                                 self.shortcutSearchField.currentEditor == self.window.firstResponder;
    NSRange shortcutSelection = restoreShortcutSearch ? self.shortcutSearchField.currentEditor.selectedRange : NSMakeRange(0, 0);
    BOOL retainSegments = [[self segmentedStructureForPane:SnapshotPane(self.snapshot,self.selectedPaneId)]
      isEqual:[self segmentedStructureForPane:SnapshotPane(snapshot,self.selectedPaneId)]];
    self.snapshot = snapshot;
    NSString* nextPaneId = NativeString(DictionaryValue(snapshot, @"selectedPaneId"), @"account");
    self.selectedPaneId = SnapshotPane(snapshot, self.selectedPaneId ?: @"") ? (self.selectedPaneId ?: nextPaneId) : nextPaneId;
    // The current route owns profile selection. Metadata identifies the opener
    // and must not navigate away from a detail page during background refresh.
    [self applyAppearanceFromSnapshot];
    [self rebuildToolbar];
    NSDictionary* pane = SnapshotPane(self.snapshot, self.selectedPaneId ?: @"account");
    if (pane[@"siteSearch"] && self.searchSitesView.superview && [self.searchSitesView.catalog[@"profileId"] isEqual:pane[@"siteSearch"][@"profileId"]]) {
      [self.searchSitesView updateCatalog:pane[@"siteSearch"]];
    } else if (retainShortcuts) {
      // Background settings/auth refreshes must not tear down the live filter.
    } else if (retainAppIcons) {
      self.appIconPicker.options=nextIcons;
    } else if (retainAppearance) {
      [self selectAppearancePreference:NativeString(snapshot[@"appearance"],@"system")];
      [self updateSegmentedRowsInPlace:pane];
      [self updateCheckboxRowsInPlace:pane];
    } else if (retainSegments) {
      BOOL segmentsUpdated = [self updateSegmentedRowsInPlace:pane];
      BOOL checkboxesUpdated = [self updateCheckboxRowsInPlace:pane];
      // Keep the controls and their in-flight native animations on value-only
      // acknowledgements. Structural or disabled-state changes still rebuild.
      if (!segmentsUpdated && !checkboxesUpdated && ![self applyChatPaneSnapshotIfPossible:pane]) [self rebuildPaneContent];
    } else if (![self applyChatPaneSnapshotIfPossible:pane]) {
      [self rebuildPaneContent];
    }
    if ([snapshot[@"showUpToDateToast"] boolValue]) [self showUpToDateToast];
    if (!retainShortcuts && restoreShortcutSearch) {
      [self.window makeFirstResponder:self.shortcutSearchField];
      NSUInteger length = self.shortcutSearchField.stringValue.length;
      NSUInteger location = MIN(shortcutSelection.location, length);
      self.shortcutSearchField.currentEditor.selectedRange = NSMakeRange(location, MIN(shortcutSelection.length, length - location));
    }
    return YES;
  } @catch (NSException* exception) {
    NSLog(@"[macos-settings] updateWithSnapshotJson exception: %@ %@", exception.name, exception.reason);
    return NO;
  }
}

- (BOOL)focus {
  if (!self.window) return NO;
  // Action acknowledgements also call focus during continuous color previews.
  // Preserve the key popup (and its field editor/tracking responder) instead of
  // focusing its parent and triggering windowDidResignKey dismissal.
  NSWindow* key = NSApp.keyWindow;
  for (NSWindow* owner = key; owner; owner = owner.parentWindow) {
    if (owner == self.window) return YES;
  }
  RadiusAgentActivateApp();
  [self.window makeKeyAndOrderFront:nil];
  return YES;
}

- (BOOL)closeWindowController {
  if (!self.window) return NO;
  [self.window close];
  return YES;
}

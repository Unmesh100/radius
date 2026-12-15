- (void)settingsValueChanged:(NSControl*)sender {
  NSDictionary* payload = objc_getAssociatedObject(sender, kActionPayloadKey);
  if (!payload) return;
  NSMutableDictionary* action = [payload mutableCopy];
  if ([sender isKindOfClass:RadiusSettingsSlider.class]) [(RadiusSettingsSlider*)sender updateValueLabel];
  action[@"value"] = ([sender isKindOfClass:NSSlider.class] || [sender isKindOfClass:RadiusSettingsValueStepper.class]) ? @(sender.doubleValue) : sender.stringValue;
  InvokeActionCallback(JsonString(action));
}

#pragma mark - Actions

- (void)cancelProfileSheet:(id)sender {
  [self closeProfileSheet];
  (void)sender;
}

- (void)confirmCreateProfileSheet:(id)sender {
  if (![self.profileSheetMode isEqualToString:@"create"] || !self.profileSheet) return;
  NSString* name = [self.profileSheetInput.stringValue stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (name.length == 0) return;
  NSNumber* sourceWindowId = self.profileSheetSourceWindowId;
  [self closeProfileSheet];
  NSMutableDictionary* payload = [@{
    @"type" : @"create-profile",
    @"name" : name,
  } mutableCopy];
  if (sourceWindowId) payload[@"sourceWindowId"] = sourceWindowId;
  EmitActionPayload(payload);
  (void)sender;
}

- (void)confirmRenameProfileSheet:(id)sender {
  NSString* profileId = NativeString(DictionaryValue(self.profileSheetProfileItem, @"id"), @"");
  NSString* name = [self.profileSheetInput.stringValue stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (profileId.length == 0 || name.length == 0) return;
  [self closeProfileSheet];
  EmitActionPayload(@{
    @"type" : @"rename-profile",
    @"profileId" : profileId,
    @"name" : name,
  });
  (void)sender;
}

- (void)confirmDeleteProfileSheet:(id)sender {
  NSString* profileId = NativeString(DictionaryValue(self.profileSheetProfileItem, @"id"), @"");
  NSString* profileName = NativeString(DictionaryValue(self.profileSheetProfileItem, @"name"), @"");
  NSString* value = [self.profileSheetInput.stringValue stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (profileId.length == 0 || ![value isEqualToString:profileName]) return;
  [self closeProfileSheet];
  EmitActionPayload(@{
    @"type" : @"delete-profile",
    @"profileId" : profileId,
  });
  (void)sender;
}

- (void)makeDefaultProfile:(id)sender {
  NSDictionary* profileItem = [self currentSelectedProfileItem];
  NSString* profileId = NativeString(DictionaryValue(profileItem, @"id"), @"");
  if (profileId.length == 0) return;
  EmitActionPayload(@{
    @"type" : @"set-default-profile",
    @"profileId" : profileId,
  });
  (void)sender;
}

- (void)openElectronSectionFromButton:(NSButton*)sender {
  EmitActionPayload(@{
    @"type" : @"open-electron-section",
    @"section" : NativeString(sender.identifier, self.selectedPaneId ?: @"account"),
  });
}

- (void)showChatAgentMenu:(NSButton*)sender {
  id associated = objc_getAssociatedObject(sender, kActionPayloadKey);
  NSDictionary* actionPayload = [associated isKindOfClass:[NSDictionary class]] ? (NSDictionary*)associated : nil;
  id defaultAssociated = objc_getAssociatedObject(sender, kChatDefaultPayloadKey);
  NSDictionary* defaultPayload = [defaultAssociated isKindOfClass:[NSDictionary class]] ? (NSDictionary*)defaultAssociated : nil;
  id defaultValue = objc_getAssociatedObject(sender, kChatIsDefaultProviderKey);
  BOOL isDefaultProvider = [defaultValue respondsToSelector:@selector(boolValue)] && [defaultValue boolValue];
  id configuredValue = objc_getAssociatedObject(sender, kChatIsConfiguredHarnessKey);
  BOOL isConfiguredHarness = [configuredValue respondsToSelector:@selector(boolValue)] && [configuredValue boolValue];
  id disconnectAssociated = objc_getAssociatedObject(sender, kChatDisconnectPayloadKey);
  NSDictionary* disconnectPayload = [disconnectAssociated isKindOfClass:[NSDictionary class]] ? (NSDictionary*)disconnectAssociated : nil;
  id menuLabelAssociated = objc_getAssociatedObject(sender, kChatMenuActionLabelKey);
  NSString* menuActionLabel = [menuLabelAssociated isKindOfClass:[NSString class]] ? (NSString*)menuLabelAssociated : @"";
  id secondaryAssociated = objc_getAssociatedObject(sender, kChatSecondaryPayloadKey);
  NSDictionary* secondaryPayload = [secondaryAssociated isKindOfClass:[NSDictionary class]] ? (NSDictionary*)secondaryAssociated : nil;
  id secondaryLabelAssociated = objc_getAssociatedObject(sender, kChatSecondaryActionLabelKey);
  NSString* secondaryActionLabel = [secondaryLabelAssociated isKindOfClass:[NSString class]] ? (NSString*)secondaryLabelAssociated : @"";

  NSMenu* agentMenu = [[NSMenu alloc] init];
  agentMenu.autoenablesItems = NO;
  if (@available(macOS 14.0, *)) {
    agentMenu.presentationStyle = NSMenuPresentationStyleRegular;
  }

  NSMenuItem* defaultItem = [[NSMenuItem alloc] initWithTitle:@"Make Default Harness" action:@selector(performNativeRowAction:) keyEquivalent:@""];
  defaultItem.target = self;
  defaultItem.enabled = defaultPayload != nil && !isDefaultProvider;
  if (defaultPayload) {
    objc_setAssociatedObject(defaultItem, kActionPayloadKey, defaultPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  [agentMenu addItem:defaultItem];

  BOOL hasActionSection = NO;
  if (actionPayload) {
    [agentMenu addItem:[NSMenuItem separatorItem]];
    hasActionSection = YES;

    NSString* actionTitle = menuActionLabel.length > 0 ? menuActionLabel : (isConfiguredHarness ? @"Open Setup" : @"Configure");
    NSMenuItem* connectionItem = [[NSMenuItem alloc] initWithTitle:actionTitle action:@selector(performNativeRowAction:) keyEquivalent:@""];
    connectionItem.target = self;
    objc_setAssociatedObject(connectionItem, kActionPayloadKey, actionPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [agentMenu addItem:connectionItem];
  }

  if (secondaryPayload) {
    if (!hasActionSection) {
      [agentMenu addItem:[NSMenuItem separatorItem]];
    }
    NSString* secondaryTitle = secondaryActionLabel.length > 0 ? secondaryActionLabel : @"More Options";
    NSMenuItem* secondaryItem = [[NSMenuItem alloc] initWithTitle:secondaryTitle action:@selector(performNativeRowAction:) keyEquivalent:@""];
    secondaryItem.target = self;
    objc_setAssociatedObject(secondaryItem, kActionPayloadKey, secondaryPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [agentMenu addItem:secondaryItem];
  }

  if (disconnectPayload && (!actionPayload || ![disconnectPayload isEqualToDictionary:actionPayload])) {
    NSMenuItem* disconnectItem = [[NSMenuItem alloc] initWithTitle:@"Disconnect" action:@selector(performNativeRowAction:) keyEquivalent:@""];
    disconnectItem.target = self;
    objc_setAssociatedObject(disconnectItem, kActionPayloadKey, disconnectPayload, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [agentMenu addItem:disconnectItem];
  }

  RadiusSettingsPresentMenu(agentMenu, sender);
}

- (void)adoptPanesFromActionReply:(NSString*)replyJson {
  NSDictionary* panes = SnapshotPanes(ParseSnapshotJson(replyJson));
  if (!panes.count) return;
  NSMutableDictionary* snapshot = [self.snapshot mutableCopy];
  NSMutableDictionary* merged = [SnapshotPanes(self.snapshot) mutableCopy];
  [merged addEntriesFromDictionary:panes];
  snapshot[@"panes"] = merged;
  self.snapshot = snapshot;
}

- (void)editSearchSite:(NSDictionary*)payload {
  RadiusSearchSiteAlert* sheet = [[RadiusSearchSiteAlert alloc] init];
  NSDictionary* site = payload[@"site"];
  sheet.messageText = site ? @"Edit Site" : @"Add Site";
  sheet.informativeText = @"Use %s in the search URL where the query goes.";
  NSButton* save = [sheet addButtonWithTitle:@"Save"];
  [sheet addButtonWithTitle:@"Cancel"];
  NSView* form = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 388, 134)];
  NSMutableArray<NSTextField*>* inputs = [NSMutableArray array];
  NSArray* labels = @[ @"Name", @"Alias", @"Search URL" ];
  NSArray* examples = @[ @"Team wiki", @"wiki", @"https://wiki.example/search?q=%s" ];
  for (NSUInteger i = 0; i < labels.count; i++) {
    CGFloat y = 109 - i * 32;
    NSTextField* label = [NSTextField labelWithString:labels[i]];
    label.frame = NSMakeRect(0, y, 86, 18);
    [form addSubview:label];
    NSTextField* field = [[NSTextField alloc] initWithFrame:NSMakeRect(92, y - 2, 292, 24)];
    field.accessibilityLabel = labels[i];
    field.placeholderString = examples[i];
    field.stringValue = NativeString(site[@[ @"name", @"alias", @"template" ][i]], @"");
    [form addSubview:field];
    [inputs addObject:field];
  }
  NSButton* enabled = [NSButton checkboxWithTitle:@"Enabled" target:nil action:nil];
  enabled.frame = NSMakeRect(92, 6, 200, 22);
  enabled.state = !site || [site[@"enabled"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
  [form addSubview:enabled];
  sheet.accessoryView = form;
  sheet.saveChanges = ^NSDictionary* {
    NSMutableDictionary* change = [@{@"type" : @"save-search-site",
      @"profileId" : payload[@"profileId"],
      @"name" : inputs[0].stringValue,
      @"alias" : inputs[1].stringValue,
      @"template" : inputs[2].stringValue,
      @"enabled" : @(enabled.state == NSControlStateValueOn)} mutableCopy];
    if (site[@"id"]) change[@"id"] = site[@"id"];
    return ParseSnapshotJson(EmitActionPayload(change));
  };
  [sheet beginSheetModalForWindow:self.window
                completionHandler:^(NSModalResponse response) {
                  sheet.saveChanges = nil;
                }];
  save.target = sheet;
  save.action = @selector(save:);
}

- (void)performNativeRowAction:(id)sender {
  id associated = objc_getAssociatedObject(sender, kActionPayloadKey);
  if ([associated isKindOfClass:[NSDictionary class]]) {
    if ([associated[@"type"] isEqual:@"edit-search-site"]) {
      [self editSearchSite:associated];
      return;
    }
    if ([associated[@"type"] isEqual:@"choose-default-download-directory"]) {
      NSOpenPanel* chooser = NSOpenPanel.openPanel;
      chooser.canChooseDirectories = YES;
      chooser.canChooseFiles = NO;
      chooser.canCreateDirectories = YES;
      chooser.allowsMultipleSelection = NO;
      chooser.prompt = @"Choose Folder";
      NSDictionary* row = RowWithId(SnapshotPane(self.snapshot, @"general")[@"rows"], @"default-download-directory");
      NSString* current = NativeString(row[@"description"], @"");
      if (current.length) chooser.directoryURL = [NSURL fileURLWithPath:[current stringByExpandingTildeInPath] isDirectory:YES];
      [chooser beginSheetModalForWindow:self.window
                      completionHandler:^(NSModalResponse result) {
                        if (result == NSModalResponseOK && chooser.URL.isFileURL) EmitActionPayload(@{@"type" : @"set-default-download-directory", @"directory" : chooser.URL.path});
                      }];
      return;
    }
    if ([associated[@"type"] isEqual:@"select-section"]) {
      [self selectPane:associated[@"section"] emitAction:YES];
      return;
    }
    if ([associated[@"type"] isEqual:@"saved-data"] && [associated[@"operation"] isEqual:@"open"]) {
      [self visitSettingsRoute:@{@"paneId" : @"saved-data"}];
      EmitActionPayload((NSDictionary*)associated);
      return;
    }
    if ([associated[@"type"] isEqual:@"import-data"]) {
      NSMutableDictionary* payload = [associated mutableCopy];
      BOOL entry = [@[ @"open", @"source" ] containsObject:payload[@"operation"]];
      if (entry && ![self.selectedPaneId isEqual:@"imports"] && SnapshotPane(self.snapshot, @"imports")) {
        if ([self.selectedPaneId isEqual:@"profiles"] && self.showingProfileDetail && self.selectedProfileId.length)
          payload[@"profileId"] = self.selectedProfileId;
        // The pane held here still describes the previous import. The handler
        // answers with the one this action starts, so that is what opens.
        [self adoptPanesFromActionReply:EmitActionPayload(payload)];
        [self visitSettingsRoute:@{@"paneId":@"imports"}];
        return;
      } else if ([payload[@"operation"] isEqual:@"back"] && [self.selectedPaneId isEqual:@"imports"]) {
        if (self.navigationIndex > 0) [self settingsGoBack:nil];
        else [self selectPane:NativeString(SnapshotPane(self.snapshot,@"imports")[@"parentPaneId"],@"profiles") emitAction:YES];
      }
      EmitActionPayload(payload);
      return;
    }
    EmitActionPayload((NSDictionary*)associated);
    return;
  }
  NSString* ident = [sender respondsToSelector:@selector(identifier)] ? [sender identifier] : nil;
  EmitActionPayload(@{@"type" : NativeString(ident, @"noop")});
}

- (void)showChatAdvancedSetupHelp:(NSButton*)sender {
  id titleValue = objc_getAssociatedObject(sender, kChatAdvancedSetupHelpTitleKey);
  id textValue = objc_getAssociatedObject(sender, kChatAdvancedSetupHelpTextKey);
  id docsURLValue = objc_getAssociatedObject(sender, kChatAdvancedSetupHelpDocsURLKey);
  NSString* title = [titleValue isKindOfClass:[NSString class]] ? (NSString*)titleValue : @"Authentication settings";
  NSString* text = [textValue isKindOfClass:[NSString class]] ? (NSString*)textValue : @"";
  NSString* docsURL = [docsURLValue isKindOfClass:[NSString class]] ? (NSString*)docsURLValue : @"";
  if (text.length == 0) return;

  const CGFloat contentWidth = 310.0;
  const CGFloat horizontalPadding = 16.0;
  const CGFloat titleHeight = 18.0;
  const CGFloat titleToBodyGap = 8.0;
  const CGFloat docsButtonHeight = 28.0;
  const CGFloat bodyToButtonGap = 12.0;
  const CGFloat bodyWidth = contentWidth - (horizontalPadding * 2.0);
  BOOL hasDocsURL = docsURL.length > 0;
  CGFloat docsFooterHeight = hasDocsURL ? docsButtonHeight + bodyToButtonGap : 0.0;
  NSDictionary* bodyAttributes = @{NSFontAttributeName : [NSFont systemFontOfSize:12.0]};
  CGFloat bodyHeight = ceil([text boundingRectWithSize:NSMakeSize(bodyWidth, CGFLOAT_MAX)
                                               options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
                                            attributes:bodyAttributes]
      .size.height);
  CGFloat contentHeight = horizontalPadding + titleHeight + titleToBodyGap + bodyHeight + docsFooterHeight + horizontalPadding;

  NSView* contentView = [[NSView alloc] initWithFrame:NSMakeRect(0.0, 0.0, contentWidth, contentHeight)];
  NSTextField* titleField = [NSTextField labelWithString:title];
  titleField.frame = NSMakeRect(
    horizontalPadding, contentHeight - horizontalPadding - titleHeight, bodyWidth, titleHeight);
  titleField.font = [NSFont systemFontOfSize:13.0 weight:NSFontWeightSemibold];
  [contentView addSubview:titleField];

  NSTextField* bodyField = [NSTextField wrappingLabelWithString:text];
  bodyField.frame = NSMakeRect(horizontalPadding, horizontalPadding + docsFooterHeight, bodyWidth, bodyHeight);
  bodyField.font = [NSFont systemFontOfSize:12.0];
  bodyField.textColor = [NSColor secondaryLabelColor];
  bodyField.maximumNumberOfLines = 0;
  [contentView addSubview:bodyField];

  if (hasDocsURL) {
    CGFloat docsButtonWidth = ChatProviderActionButtonWidth(@"Read docs");
    NSButton* docsButton = [NSButton buttonWithTitle:@"" target:self action:nil];
    docsButton.frame = NSMakeRect(
      contentWidth - horizontalPadding - docsButtonWidth,
      horizontalPadding,
      docsButtonWidth,
      docsButtonHeight);
    [self applyChatButtonStyle:@"secondary" title:@"Read docs" enabled:YES toButton:docsButton];
    docsButton.action = @selector(openChatAdvancedSetupDocs:);
    objc_setAssociatedObject(docsButton, kActionPayloadKey, @{
      @"type" : @"open-url",
      @"url" : docsURL,
    },
      OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [contentView addSubview:docsButton];
  }

  NSViewController* viewController = [[NSViewController alloc] init];
  viewController.view = contentView;
  [self.chatAdvancedSetupHelpPopover performClose:nil];
  NSPopover* popover = [[RadiusSettingsPopover alloc] init];
  popover.behavior = NSPopoverBehaviorTransient;
  popover.animates = YES;
  popover.contentViewController = viewController;
  popover.contentSize = NSMakeSize(contentWidth, contentHeight);
  popover.delegate = self;
  self.chatAdvancedSetupHelpPopover = popover;
  [popover showRelativeToRect:sender.bounds ofView:sender preferredEdge:NSMaxYEdge];
}

- (void)openChatAdvancedSetupDocs:(NSButton*)sender {
  [self.chatAdvancedSetupHelpPopover performClose:nil];
  [self performNativeRowAction:sender];
}

- (void)beginChatApiKeyActionForField:(NSTextField*)field button:(NSButton*)button accessibilityLabel:(NSString*)label {
  if (!field || !button || !button.enabled) return;

  field.enabled = NO;
  button.enabled = NO;
  id siblingAssociated = objc_getAssociatedObject(button, kChatApiKeySiblingButtonKey);
  if ([siblingAssociated isKindOfClass:[NSButton class]]) {
    ((NSButton*)siblingAssociated).enabled = NO;
  }
  button.title = @"";
  button.attributedTitle = [[NSAttributedString alloc] initWithString:@""];
  button.accessibilityLabel = label;

  id associatedSpinner = objc_getAssociatedObject(button, kChatApiKeySaveSpinnerKey);
  if ([associatedSpinner isKindOfClass:[NSProgressIndicator class]]) {
    NSProgressIndicator* spinner = (NSProgressIndicator*)associatedSpinner;
    spinner.hidden = NO;
    [spinner startAnimation:nil];
  }
}

- (void)saveChatApiKeyFromField:(NSTextField*)field payload:(NSDictionary*)payload button:(NSButton*)button {
  if (!field || !payload) {
    NSLog(@"[browser-shell:settings:api-key] save field aborted field=%@ payload=%@",
      field ? @"yes" : @"no",
      payload ? @"yes" : @"no");
    return;
  }
  NSMutableDictionary* nextPayload = [payload mutableCopy];
  NSString* actionType = NativeString(DictionaryValue(nextPayload, @"type"), @"");
  NSString* rawValue = field.stringValue ?: @"";
  BOOL showsConfiguredMask = [objc_getAssociatedObject(field, kChatApiKeyConfiguredMaskKey) boolValue];
  if (showsConfiguredMask && [rawValue isEqualToString:kChatConfiguredApiKeyMaskValue]) {
    NSLog(@"[browser-shell:settings:api-key] save skipped because configured mask is unchanged");
    return;
  }
  NSString* trimmedValue = [rawValue stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  id removeAssociated = objc_getAssociatedObject(field, kChatApiKeyRemovePayloadKey);
  if (trimmedValue.length == 0 && [removeAssociated isKindOfClass:[NSDictionary class]]) {
    NSLog(@"[browser-shell:settings:api-key] empty field removing configured API key");
    [self beginChatApiKeyActionForField:field button:button accessibilityLabel:@"Removing API key"];
    EmitActionPayload((NSDictionary*)removeAssociated);
    return;
  }
  if ([actionType isEqualToString:@"submit-harness-settings"]) {
    NSDictionary* existingValues = NativeDictionary(DictionaryValue(nextPayload, @"values"));
    NSMutableDictionary* values = existingValues ? [existingValues mutableCopy] : [NSMutableDictionary dictionary];
    values[@"apiKey"] = field.stringValue;
    nextPayload[@"values"] = values;
    [nextPayload removeObjectForKey:@"apiKey"];
  } else {
    nextPayload[@"apiKey"] = rawValue;
  }
  NSLog(@"[browser-shell:settings:api-key] save field emitting actionType=%@ provider=%@ harnessId=%@ setupLaneId=%@ agent=%@ hasApiKey=%@ apiKeyLength=%lu rawLength=%lu",
    actionType,
    NativeString(DictionaryValue(nextPayload, @"provider"), @""),
    NativeString(DictionaryValue(nextPayload, @"harnessId"), @""),
    NativeString(DictionaryValue(nextPayload, @"setupLaneId"), @""),
    NativeString(DictionaryValue(nextPayload, @"agent"), @""),
    trimmedValue.length > 0 ? @"yes" : @"no",
    (unsigned long)trimmedValue.length,
    (unsigned long)rawValue.length);
  [self beginChatApiKeyActionForField:field button:button accessibilityLabel:@"Saving API key"];
  EmitActionPayload(nextPayload);
}

- (void)saveChatApiKeyFromButton:(NSButton*)sender {
  id payload = objc_getAssociatedObject(sender, kActionPayloadKey);
  id field = objc_getAssociatedObject(sender, kChatApiKeyFieldKey);
  NSLog(@"[browser-shell:settings:api-key] save button clicked payload=%@ field=%@",
    [payload isKindOfClass:[NSDictionary class]] ? @"yes" : @"no",
    [field isKindOfClass:[NSTextField class]] ? @"yes" : @"no");
  if (![payload isKindOfClass:[NSDictionary class]] || ![field isKindOfClass:[NSTextField class]]) {
    NSLog(@"[browser-shell:settings:api-key] save button missing associated payload or field");
    EmitActionPayload(@{@"type" : @"noop", @"reason" : @"missing-api-key-field"});
    return;
  }
  [self saveChatApiKeyFromField:(NSTextField*)field payload:(NSDictionary*)payload button:sender];
}

- (void)removeChatApiKeyFromButton:(NSButton*)sender {
  id payload = objc_getAssociatedObject(sender, kActionPayloadKey);
  id field = objc_getAssociatedObject(sender, kChatApiKeyFieldKey);
  NSLog(@"[browser-shell:settings:api-key] remove button clicked payload=%@ field=%@",
    [payload isKindOfClass:[NSDictionary class]] ? @"yes" : @"no",
    [field isKindOfClass:[NSTextField class]] ? @"yes" : @"no");
  if (![payload isKindOfClass:[NSDictionary class]] || ![field isKindOfClass:[NSTextField class]]) {
    NSLog(@"[browser-shell:settings:api-key] remove button missing associated payload or field");
    EmitActionPayload(@{@"type" : @"noop", @"reason" : @"missing-api-key-remove-action"});
    return;
  }
  [self beginChatApiKeyActionForField:(NSTextField*)field button:sender accessibilityLabel:@"Removing API key"];
  EmitActionPayload((NSDictionary*)payload);
}

- (void)saveChatApiKeyFromTextField:(NSTextField*)sender {
  id payload = objc_getAssociatedObject(sender, kActionPayloadKey);
  id saveButton = objc_getAssociatedObject(sender, kChatApiKeySaveButtonKey);
  NSLog(@"[browser-shell:settings:api-key] save text field submitted payload=%@",
    [payload isKindOfClass:[NSDictionary class]] ? @"yes" : @"no");
  if (![payload isKindOfClass:[NSDictionary class]]) {
    NSLog(@"[browser-shell:settings:api-key] save text field missing associated payload");
    EmitActionPayload(@{@"type" : @"noop", @"reason" : @"missing-api-key-payload"});
    return;
  }
  [self saveChatApiKeyFromField:sender
                        payload:(NSDictionary*)payload
                         button:[saveButton isKindOfClass:[NSButton class]] ? (NSButton*)saveButton : nil];
}

- (void)defaultChatAgentSelectionChanged:(NSPopUpButton*)sender {
  NSMenuItem* item = sender.selectedItem;
  id payload = objc_getAssociatedObject(item, kActionPayloadKey);
  if ([payload isKindOfClass:[NSDictionary class]]) {
    EmitActionPayload((NSDictionary*)payload);
  }
}

- (NSDictionary*)currentShortcutsPane {
  return SnapshotPane(self.snapshot, @"shortcuts");
}

- (NSArray<NSDictionary*>*)visibleShortcutCommandsForPane:(NSDictionary*)pane {
  NSArray<NSDictionary*>* commands = [self shortcutCommandsForPane:pane];
  NSString* selectedCategory = self.selectedShortcutCategory.length > 0 ? self.selectedShortcutCategory : @"all";
  NSString* query = [self.shortcutSearchQuery ?: @"" stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]].lowercaseString;
  NSMutableOrderedSet* categoryOrder = [NSMutableOrderedSet orderedSet];
  for (NSDictionary* category in NativeArray([self shortcutsDataForPane:pane][@"categories"]) ?: @[]) [categoryOrder addObject:NativeString(category[@"id"], @"")];
  for (NSDictionary* command in commands) [categoryOrder addObject:NativeString(command[@"category"], @"")];
  NSArray<NSString*>* orderedCategories = categoryOrder.array;
  NSMutableArray<NSDictionary*>* visibleCommands = [NSMutableArray array];

  for (NSString* categoryId in orderedCategories) {
    if (![selectedCategory isEqualToString:@"all"] && ![selectedCategory isEqualToString:categoryId]) continue;
    for (NSDictionary* command in commands) {
      NSString* commandCategory = NativeString(DictionaryValue(command, @"category"), @"");
      if (![commandCategory isEqualToString:categoryId]) continue;
      if (!RadiusSettingsShortcutMatches(command,query)) continue;
      [visibleCommands addObject:command];
    }
  }

  return visibleCommands;
}

- (void)recordSelectedShortcut {
  for (NSView* group in self.shortcutListView.subviews) for (NSView* view in group.subviews) {
    if ([view isKindOfClass:ShortcutRecorderControl.class] && [((ShortcutRecorderControl*)view).commandId isEqual:self.selectedShortcutCommandId]) {
      [(ShortcutRecorderControl*)view beginRecording]; return;
    }
  }
}

- (void)focusShortcutListAfterRebuild {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.shortcutListView && self.shortcutListView.window == self.window) {
      [self.window makeFirstResponder:self.shortcutListView];
      for (NSView* group in self.shortcutListView.subviews) for (NSView* row in group.subviews) {
        id commandId = objc_getAssociatedObject(row,kActionPayloadKey);
        if ([commandId isKindOfClass:NSString.class] && [commandId isEqual:self.selectedShortcutCommandId]) [row scrollRectToVisible:row.bounds];
      }
    }
  });
}

- (void)selectShortcutCommandFromButton:(id)sender {
  id associated = objc_getAssociatedObject(sender, kActionPayloadKey);
  if ([associated isKindOfClass:[NSString class]] && [(NSString*)associated length] > 0) {
    self.selectedShortcutCommandId = (NSString*)associated;
    [self rebuildPaneContent];
    [self focusShortcutListAfterRebuild];
  }
}

- (void)moveShortcutSelectionBy:(NSInteger)delta {
  NSArray<NSDictionary*>* commands = [self visibleShortcutCommandsForPane:[self currentShortcutsPane]];
  if (commands.count == 0) return;

  NSInteger selectedIndex = -1;
  for (NSUInteger index = 0; index < commands.count; index += 1) {
    NSString* commandId = NativeString(DictionaryValue(commands[index], @"id"), @"");
    if ([commandId isEqualToString:self.selectedShortcutCommandId ?: @""]) {
      selectedIndex = (NSInteger)index;
      break;
    }
  }

  NSInteger nextIndex = selectedIndex < 0 ? 0 : selectedIndex + delta;
  nextIndex = MAX(0, MIN((NSInteger)commands.count - 1, nextIndex));
  NSString* nextCommandId = NativeString(DictionaryValue(commands[(NSUInteger)nextIndex], @"id"), @"");
  if (nextCommandId.length == 0 || [nextCommandId isEqualToString:self.selectedShortcutCommandId ?: @""]) return;

  self.selectedShortcutCommandId = nextCommandId;
  [self rebuildPaneContent];
  [self focusShortcutListAfterRebuild];
}

- (void)moveShortcutSelectionToBeginning {
  NSArray<NSDictionary*>* commands = [self visibleShortcutCommandsForPane:[self currentShortcutsPane]];
  NSString* commandId = NativeString(DictionaryValue(commands.firstObject, @"id"), @"");
  if (commandId.length == 0 || [commandId isEqualToString:self.selectedShortcutCommandId ?: @""]) return;
  self.selectedShortcutCommandId = commandId;
  [self rebuildPaneContent];
  [self focusShortcutListAfterRebuild];
}

- (void)moveShortcutSelectionToEnd {
  NSArray<NSDictionary*>* commands = [self visibleShortcutCommandsForPane:[self currentShortcutsPane]];
  NSString* commandId = NativeString(DictionaryValue(commands.lastObject, @"id"), @"");
  if (commandId.length == 0 || [commandId isEqualToString:self.selectedShortcutCommandId ?: @""]) return;
  self.selectedShortcutCommandId = commandId;
  [self rebuildPaneContent];
  [self focusShortcutListAfterRebuild];
}

- (void)selectShortcutCategoryFromPopup:(NSPopUpButton*)sender {
  id represented = sender.selectedItem.representedObject;
  self.selectedShortcutCategory = [represented isKindOfClass:[NSString class]]
                                    ? (NSString*)represented
                                    : @"all";
  [self rebuildPaneContent];
}

- (void)selectShortcutCategoryFromMenuItem:(NSMenuItem*)sender {
  id represented = sender.representedObject;
  self.selectedShortcutCategory = [represented isKindOfClass:[NSString class]]
                                    ? (NSString*)represented
                                    : @"all";
  [self rebuildPaneContent];
}

- (void)showShortcutCategoryMenu:(NSButton*)sender {
  NSDictionary* data = [self shortcutsDataForPane:[self currentShortcutsPane]];
  NSArray<NSDictionary*>* categories = NativeArray(DictionaryValue(data, @"categories")) ?: @[];
  NSString* selectedCategory = self.selectedShortcutCategory.length > 0 ? self.selectedShortcutCategory : @"all";

  NSMenu* menu = [[NSMenu alloc] init];
  menu.autoenablesItems = NO;
  if (@available(macOS 14.0, *)) {
    menu.presentationStyle = NSMenuPresentationStyleRegular;
  }

  NSMenuItem* allItem = [[NSMenuItem alloc] initWithTitle:@"All Shortcuts" action:@selector(selectShortcutCategoryFromMenuItem:) keyEquivalent:@""];
  allItem.target = self;
  allItem.representedObject = @"all";
  allItem.state = [selectedCategory isEqualToString:@"all"] ? NSControlStateValueOn : NSControlStateValueOff;
  [menu addItem:allItem];
  [menu addItem:[NSMenuItem separatorItem]];

  for (NSDictionary* category in categories) {
    NSString* categoryId = NativeString(DictionaryValue(category, @"id"), @"");
    if (categoryId.length == 0) continue;
    NSString* label = NativeString(DictionaryValue(category, @"label"), categoryId);
    NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:label action:@selector(selectShortcutCategoryFromMenuItem:) keyEquivalent:@""];
    item.target = self;
    item.representedObject = categoryId;
    item.state = [selectedCategory isEqualToString:categoryId] ? NSControlStateValueOn : NSControlStateValueOff;
    [menu addItem:item];
  }

  RadiusSettingsPresentMenu(menu, sender);
}

- (void)confirmResetAllShortcuts:(id)sender {
  [self.shortcutResetPanel dismissCard];
  self.shortcutResetPanel = [[RadiusSettingsQuestionPanel alloc] initWithTitle:@"Reset all shortcuts?" message:@"Restore the default shortcuts and remove your custom key assignments." placeholder:nil confirm:@"Reset All"];
  self.shortcutResetPanel.completion = ^(NSString* value) { EmitActionPayload(@{@"type":@"reset-all-keybindings"}); };
  [self.shortcutResetPanel presentInWindow:self.window];
}
- (void)showShortcutCategoryFromOverflow:(id)sender {
  [self showShortcutCategoryMenu:(NSButton*)self.shortcutSearchField];
}
- (void)showShortcutOverflowMenu:(NSButton*)sender {
  NSMenu* menu = [[NSMenu alloc] init];
  menu.autoenablesItems = NO;
  if (@available(macOS 14.0, *)) {
    menu.presentationStyle = NSMenuPresentationStyleRegular;
  }

  NSMenuItem* resetAllItem = [[NSMenuItem alloc] initWithTitle:@"Reset All Shortcuts…" action:@selector(confirmResetAllShortcuts:) keyEquivalent:@""];
  resetAllItem.target = self;
  objc_setAssociatedObject(resetAllItem, kActionPayloadKey, @{@"type" : @"reset-all-keybindings"}, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  [menu addItem:resetAllItem];
  [menu addItem:NSMenuItem.separatorItem];
  NSMenuItem* filter = [[NSMenuItem alloc] initWithTitle:@"Filter by Category…" action:@selector(showShortcutCategoryFromOverflow:) keyEquivalent:@""];
  filter.target = self; [menu addItem:filter];

  RadiusSettingsPresentMenu(menu, sender);
}

- (NSString*)shortcutPolicyTitle:(NSString*)policy {
  if ([policy isEqualToString:@"website-first"]) return @"Use Website First";
  if ([policy isEqualToString:@"prompt-after-website"]) return @"Prompt after using on Website";
  return @"Use Radius First";
}

- (void)showShortcutConflictPolicyMenu:(NSButton*)sender {
  id rowCommandId = objc_getAssociatedObject(sender, kActionPayloadKey);
  if ([rowCommandId isKindOfClass:NSString.class]) self.selectedShortcutCommandId = rowCommandId;
  NSString* commandId = self.selectedShortcutCommandId ?: @"";
  if (commandId.length == 0) return;

  NSDictionary* pane = [self currentShortcutsPane];
  NSDictionary* command = [self shortcutCommandById:commandId pane:pane];
  BOOL remappable = [DictionaryValue(command, @"remappable") respondsToSelector:@selector(boolValue)]
                      ? [DictionaryValue(command, @"remappable") boolValue]
                      : YES;
  if (!remappable) return;

  NSString* currentPolicy = NativeString(DictionaryValue(command, @"conflictPolicy"), @"radius-first");
  NSMenu* menu = [[NSMenu alloc] init];
  menu.autoenablesItems = NO;
  if (@available(macOS 14.0, *)) {
    menu.presentationStyle = NSMenuPresentationStyleRegular;
  }

  NSMenuItem* heading = [[NSMenuItem alloc] initWithTitle:@"When shortcut conflicts" action:nil keyEquivalent:@""];
  heading.enabled = NO;
  [menu addItem:heading];

  NSArray<NSString*>* policies = @[ @"website-first", @"prompt-after-website", @"radius-first" ];
  for (NSString* policy in policies) {
    NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:[self shortcutPolicyTitle:policy] action:@selector(performNativeRowAction:) keyEquivalent:@""];
    item.target = self;
    item.state = [policy isEqualToString:currentPolicy] ? NSControlStateValueOn : NSControlStateValueOff;
    objc_setAssociatedObject(item, kActionPayloadKey, @{
      @"type" : @"set-keybinding-conflict-policy",
      @"commandId" : commandId,
      @"policy" : policy,
    },
      OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    [menu addItem:item];
  }

  [menu addItem:[NSMenuItem separatorItem]];

  NSMenuItem* clearItem = [[NSMenuItem alloc] initWithTitle:@"Clear Shortcut" action:@selector(performNativeRowAction:) keyEquivalent:@""];
  clearItem.target = self;
  objc_setAssociatedObject(clearItem, kActionPayloadKey, @{
    @"type" : @"set-keybinding",
    @"commandId" : commandId,
    @"accelerator" : [NSNull null],
  },
    OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  [menu addItem:clearItem];

  NSMenuItem* resetItem = [[NSMenuItem alloc] initWithTitle:@"Reset Shortcut" action:@selector(performNativeRowAction:) keyEquivalent:@""];
  resetItem.target = self;
  objc_setAssociatedObject(resetItem, kActionPayloadKey, @{
    @"type" : @"reset-keybinding",
    @"commandId" : commandId,
  },
    OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  [menu addItem:resetItem];

  RadiusSettingsPresentMenu(menu, sender);
}

- (void)clearSelectedShortcut:(id)sender {
  (void)sender;
  if (self.selectedShortcutCommandId.length == 0) return;
  EmitActionPayload(@{
    @"type" : @"set-keybinding",
    @"commandId" : self.selectedShortcutCommandId,
    @"accelerator" : [NSNull null],
  });
}

- (void)resetSelectedShortcut:(id)sender {
  (void)sender;
  if (self.selectedShortcutCommandId.length == 0) return;
  EmitActionPayload(@{
    @"type" : @"reset-keybinding",
    @"commandId" : self.selectedShortcutCommandId,
  });
}

- (void)settingsPopupSelectionChanged:(NSPopUpButton*)sender {
  NSMenuItem* item = sender.selectedItem;
  id payload = objc_getAssociatedObject(item, kActionPayloadKey);
  if ([payload isKindOfClass:[NSDictionary class]]) {
    [self performNativeRowAction:item];
  }
}

- (void)settingsSegmentSelectionChanged:(NSSegmentedControl*)sender {
  id associated = objc_getAssociatedObject(sender, kSegmentPayloadsKey);
  NSArray* payloads = [associated isKindOfClass:[NSArray class]] ? (NSArray*)associated : nil;
  NSInteger selectedSegment = sender.selectedSegment;
  if (!payloads || selectedSegment < 0 || selectedSegment >= (NSInteger)payloads.count) {
    EmitActionPayload(@{@"type" : @"noop", @"reason" : @"missing-segment-payload"});
    return;
  }
  id payload = payloads[(NSUInteger)selectedSegment];
  if ([payload isKindOfClass:[NSDictionary class]]) {
    EmitActionPayload((NSDictionary*)payload);
    return;
  }
  EmitActionPayload(@{@"type" : @"noop", @"reason" : @"missing-segment-payload"});
}

- (void)performNativeCheckboxAction:(NSSwitch*)sender {
  id associated = objc_getAssociatedObject(sender, kActionPayloadKey);
  if ([associated isKindOfClass:[NSDictionary class]]) {
    // AppKit has already applied this click. Snapshot payloads describe the
    // next value at render time and become stale during rapid toggles.
    NSMutableDictionary* action = [associated mutableCopy];
    BOOL checked = sender.state == NSControlStateValueOn;
    if (action[@"value"]) action[@"value"] = @(checked);
    else if ([action[@"type"] isEqual:@"set-update-channel"]) action[@"channel"] = checked ? @"nightly" : @"stable";
    else if ([action[@"type"] isEqual:@"browser-sync"]) action[@"enabled"] = @(checked);
    EmitActionPayload(action);
    return;
  }
  EmitActionPayload(@{@"type" : @"noop", @"reason" : @"missing-checkbox-payload"});
}

- (void)controlTextDidEndEditing:(NSNotification*)notification {
  if (notification.object == self.profileNameField) [self commitInlineProfileName:notification.object];
  if (notification.object == self.spaceNameField) [self commitInlineSpaceName:notification.object];
}
- (void)controlTextDidChange:(NSNotification*)notification {
  if (notification.object == self.spaceNameField && self.creatingSpace) {
    self.spaceDraftName = self.spaceNameField.stringValue;
    NSUInteger length = [self.spaceDraftName stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length;
    self.spaceCreateButton.enabled = length > 0 && length <= 80 && self.spaceDraftProfileId.length > 0;
    return;
  }
  if (notification.object == self.profileNameField && self.creatingProfile) {
    self.profileDraftName = self.profileNameField.stringValue;
    self.profileCreateButton.enabled = [[self.profileDraftName stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] length]>0;
    return;
  }
  if ([notification.object isKindOfClass:[NSTextField class]]) {
    NSTextField* field = (NSTextField*)notification.object;
    BOOL showsConfiguredMask = [objc_getAssociatedObject(field, kChatApiKeyConfiguredMaskKey) boolValue];
    NSString* value = field.stringValue ?: @"";
    if (showsConfiguredMask && ![value isEqualToString:kChatConfiguredApiKeyMaskValue]) {
      NSString* replacement = ChatApiKeyReplacementAfterEditingConfiguredMask(value);
      objc_setAssociatedObject(field, kChatApiKeyConfiguredMaskKey, @NO, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
      field.stringValue = replacement;
      NSText* editor = field.currentEditor;
      if (editor) {
        editor.selectedRange = NSMakeRange(replacement.length, 0);
      }
      return;
    }
  }
  if (notification.object == self.profileSheetInput) {
    [self updateProfileSheetConfirmButtonState];
    return;
  }
  if (notification.object == self.shortcutSearchField) {
    self.shortcutSearchQuery = self.shortcutSearchField.stringValue ?: @"";
    [self rebuildShortcutResultsForPane:[self currentShortcutsPane]];
  }
}
- (void)textDidEndEditing:(NSNotification*)notification {
  NSTextView* editor = notification.object;
  NSMutableDictionary* payload = [objc_getAssociatedObject(editor,kActionPayloadKey) mutableCopy];
  if (payload) { payload[@"value"] = editor.string; EmitActionPayload(payload); }
}

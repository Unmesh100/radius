#pragma mark - Settings Navigation

// Snapshot names remain toolbarItems for bridge compatibility; their presentation
// is owned by the reusable sidebar, not an NSToolbar.
- (void)rebuildToolbar {
  NSMutableArray<NSDictionary*>* items = [NSMutableArray array];
  for (NSDictionary* item in SnapshotToolbarItems(self.snapshot)) {
    NSString* itemId = NativeString(item[@"id"], @"unknown");
    NSString* paneId = PaneIdForToolbarItem(self.snapshot, itemId);
    NSDictionary* pane = SnapshotPane(self.snapshot, paneId);
    NSString* label = NativeString(pane[@"toolbarLabel"], NativeString(pane[@"label"], itemId));
    NSMutableArray<NSString*>* terms = [NSMutableArray arrayWithObject:label];
    for (NSDictionary* row in [(NativeArray(pane[@"rows"]) ?: @[]) arrayByAddingObjectsFromArray:NativeArray(pane[@"listRows"]) ?: @[]]) {
      [terms addObject:NativeString(row[@"label"], @"")];
      [terms addObject:NativeString(row[@"description"], @"")];
    }
    [items addObject:@{
      @"paneId" : paneId,
      @"group" : [@[@"chat", @"spaces", @"profiles"] containsObject:paneId] ? @"agents"
        : [@[@"privacy", @"extensions", @"advanced"] containsObject:paneId] ? @"system"
        : [@[@"account", @"about"] containsObject:paneId] ? @"application" : @"browser",
      @"label" : label,
      @"icon" : NativeString(pane[@"toolbarIcon"], @"gearshape"),
      @"searchText" : [terms componentsJoinedByString:@" "],
    }];
  }
  self.settingsSidebar.items = items;
  self.settingsSidebar.selectedPaneId = NativeString(SnapshotPane(self.snapshot,self.selectedPaneId)[@"parentPaneId"],self.selectedPaneId);
  [self.settingsSidebar reloadItems];
}

#pragma mark - Pane Selection

- (CGFloat)settingsContentTopInset {
  return [self.selectedPaneId isEqual:@"shortcuts"] ? 104 : RadiusSettingsChromeHeight;
}
- (NSSize)settingsViewportSize {
  NSSize size = self.scrollView.contentSize; size.height -= [self settingsContentTopInset]; return size;
}
- (void)settingsScrollDidChange:(NSNotification*)notification {
  NSDictionary* pane = SnapshotPane(self.snapshot,self.selectedPaneId);
  BOOL intro = [@[@"spaces",@"profiles",@"chat",@"about"] containsObject:pane[@"kind"]] || [pane[@"introTitle"] length];
  self.pageChromeTitle.hidden = ![self.selectedPaneId isEqual:@"shortcuts"] && self.scrollView.contentView.bounds.origin.y < (intro ? 120 : 20-RadiusSettingsChromeHeight);
}
// History stores destinations, including nested details, rather than sidebar IDs.
- (NSScrollView*)settingsDetailScrollView {
  for (NSView* view in self.chatDetailContainer.subviews) {
    if ([view isKindOfClass:NSScrollView.class]) return (NSScrollView*)view;
  }
  return nil;
}
- (NSDictionary*)currentSettingsRoute {
  NSMutableDictionary* route = [@{@"paneId":self.selectedPaneId ?: @"general",
    @"scroll":NSStringFromPoint(self.scrollView.contentView.bounds.origin)} mutableCopy];
  if ([self.selectedPaneId isEqual:@"profiles"] && self.creatingProfile) { route[@"profileDraft"] = @YES; route[@"draftName"] = self.profileDraftName ?: @""; }
  if ([self.selectedPaneId isEqual:@"profiles"] && !self.creatingProfile && self.showingProfileDetail && self.selectedProfileId.length) route[@"profileId"] = self.selectedProfileId;
  if ([self.selectedPaneId isEqual:@"chat"] && self.showingChatDetail && self.selectedChatAgentId.length) {
    route[@"agentId"] = self.selectedChatAgentId;
    NSScrollView* detail = [self settingsDetailScrollView];
    if (detail) route[@"detailScroll"] = NSStringFromPoint(detail.contentView.bounds.origin);
  }
  if ([self.selectedPaneId isEqual:@"spaces"]) {
    if (self.creatingSpace) {
      route[@"spaceDraft"] = @YES; route[@"spaceDraftName"] = self.spaceDraftName ?: @"";
      if (self.spaceDraftLook) route[@"spaceDraftLook"] = self.spaceDraftLook;
      if (self.spaceDraftIcon) route[@"spaceDraftIcon"] = self.spaceDraftIcon;
      route[@"spaceDraftProfileId"] = self.spaceDraftProfileId ?: @""; route[@"spaceDraftColorId"] = self.spaceDraftColorId ?: @"blue";
    } else if (self.selectedSpaceId.length) route[@"spaceId"] = self.selectedSpaceId;
  }
  if ([self.selectedPaneId isEqual:@"sync"] && self.syncDetail.length) route[@"syncDetail"] = self.syncDetail;
  if ([self.selectedPaneId isEqual:@"appearance"] && self.showingAppIcons) {
    route[@"appIcons"]=@YES; route[@"appIconPreviewId"]=self.appIconPicker.previewId ?: self.appIconPreviewId ?: @"";
  }
  return route;
}
- (void)saveSettingsRoute {
  if (!self.navigationHistory.count) {
    self.navigationHistory = [NSMutableArray arrayWithObject:[self currentSettingsRoute]]; self.navigationIndex = 0;
  } else self.navigationHistory[self.navigationIndex] = [self currentSettingsRoute];
}
- (void)applySettingsRoute:(NSDictionary*)route {
  self.selectedPaneId = NativeString(route[@"paneId"], @"general");
  self.showingAppIcons=[route[@"appIcons"] boolValue];
  self.appIconPreviewId=NativeString(route[@"appIconPreviewId"],@"");
  self.syncDetail = NativeString(route[@"syncDetail"], @"");
  self.selectedSpaceId = NativeString(route[@"spaceId"],@"");
  self.creatingSpace = [route[@"spaceDraft"] boolValue];
  if (self.creatingSpace) {
    self.spaceDraftName = NativeString(route[@"spaceDraftName"],@"");
    self.spaceDraftLook = NativeDictionary(route[@"spaceDraftLook"]);
    self.spaceDraftIcon = NativeString(route[@"spaceDraftIcon"],@"");
    self.spaceDraftProfileId = NativeString(route[@"spaceDraftProfileId"],@"");
    self.spaceDraftColorId = NativeString(route[@"spaceDraftColorId"],@"blue");
  }
  self.creatingProfile = [route[@"profileDraft"] boolValue];
  if (self.creatingProfile) self.profileDraftName = NativeString(route[@"draftName"],@"");
  self.showingProfileDetail = self.creatingProfile || [route[@"profileId"] length] > 0;
  self.showingChatDetail = [route[@"agentId"] length] > 0;
  if (self.showingProfileDetail) { self.selectedProfileId = route[@"profileId"]; self.profileSelectionCleared = NO; }
  if (self.showingChatDetail) self.selectedChatAgentId = route[@"agentId"];
  self.settingsSidebar.selectedPaneId = NativeString(SnapshotPane(self.snapshot,self.selectedPaneId)[@"parentPaneId"],self.selectedPaneId); [self.settingsSidebar synchronizeSelection];
  [self.scrollView.contentView scrollToPoint:NSMakePoint(0,-[self settingsContentTopInset])];
  [self rebuildPaneContent];
  [self.scrollView.contentView scrollToPoint:NSPointFromString(NativeString(route[@"scroll"],NSStringFromPoint(NSMakePoint(0,-[self settingsContentTopInset]))))];
  [self.scrollView reflectScrolledClipView:self.scrollView.contentView];
  NSScrollView* detail = [self settingsDetailScrollView];
  if (detail) { [detail.contentView scrollToPoint:NSPointFromString(NativeString(route[@"detailScroll"],@"{0, 0}"))]; [detail reflectScrolledClipView:detail.contentView]; }
  // Deleted destinations normalize to the list, never a different item's detail.
  self.navigationHistory[self.navigationIndex] = [self currentSettingsRoute];
}
- (void)visitSettingsRoute:(NSDictionary*)route {
  [self saveSettingsRoute];
  NSDictionary* current = self.navigationHistory[self.navigationIndex];
  BOOL same = YES;
  for (NSString* key in @[@"paneId",@"profileId",@"agentId",@"profileDraft",@"spaceId",@"spaceDraft",@"syncDetail",@"appIcons"]) {
    if (![(current[key] ?: @"") isEqual:(route[key] ?: @"")]) same = NO;
  }
  if (same) return;
  while (self.navigationHistory.count > self.navigationIndex+1) [self.navigationHistory removeLastObject];
  [self.navigationHistory addObject:route]; self.navigationIndex = self.navigationHistory.count-1;
  [self applySettingsRoute:route];
}
- (BOOL)handleSettingsNavigationKeyEvent:(NSEvent*)event {
  if (event.type != NSEventTypeKeyDown) return NO;
  NSEventModifierFlags modifiers = event.modifierFlags &
    (NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift);
  BOOL dismissReference = self.shortcutReference && [self.selectedPaneId isEqual:@"shortcuts"] &&
                          modifiers == 0 && event.keyCode == 53;
  if (modifiers != NSEventModifierFlagCommand && !dismissReference) return NO;
  NSString* key = event.charactersIgnoringModifiers;
  BOOL back = [key isEqualToString:@"["];
  BOOL close = dismissReference || [key.lowercaseString isEqualToString:@"w"];
  if (!back && ![key isEqualToString:@"]"] && !close) return NO;
  NSWindow* source = event.window;
  NSWindow* root = source;
  while (root && root != self.window) root = root.parentWindow ?: root.sheetParent;
  if (root != self.window) return NO;
  // A child popup owns Escape until it is dismissed.
  if (dismissReference && source != self.window) return NO;

  // Recording owns every chord, even those also used by settings navigation.
  if ([source.firstResponder isKindOfClass:ShortcutRecorderControl.class] &&
      [(ShortcutRecorderControl*)source.firstResponder recordingShortcut]) {
    [(ShortcutRecorderControl*)source.firstResponder performKeyEquivalent:event];
    return YES;
  }
  // Consume at history boundaries and behind modal UI as well: these keys
  // must never fall through to an unrelated browser window.
  for (NSWindow* window = source; window != self.window; window = window.parentWindow ?: window.sheetParent) {
    if (![window isKindOfClass:RadiusSettingsMenuPanel.class] &&
        ![window isKindOfClass:RadiusSettingsPopoverWindow.class]) return YES;
  }
  if (self.window.attachedSheet || NSApp.modalWindow) return YES;
  for (NSWindow* child in self.window.childWindows) {
    // ScreenCaptureKit adds AppKit's non-modal sharing badge as a child of
    // captured windows. It is not a Settings confirmation or input surface.
    Class sharingIndicator = NSClassFromString(@"NSLocalWindowSharingWindow");
    if (sharingIndicator && [child isKindOfClass:sharingIndicator]) continue;
    if (![child isKindOfClass:RadiusSettingsMenuPanel.class] &&
        ![child isKindOfClass:RadiusSettingsPopoverWindow.class]) return YES;
  }
  if (close) {
    // Settings is an AppKit window, not an Electron BrowserWindow. Consume
    // its close chord before the application menu falls back to a browser tab.
    // performClose preserves validation and the normal windowWillClose callback
    // (including cancellation of Settings-owned OAuth flows).
    [self.window performClose:nil];
    return YES;
  }
  if (back) [self settingsGoBack:nil]; else [self settingsGoForward:nil];
  return YES;
}
- (BOOL)prepareForSettingsHistoryNavigation {
  if (![self.window makeFirstResponder:nil]) return NO;
  for (NSWindow* child in self.window.childWindows.copy) {
    if ([child isKindOfClass:RadiusSettingsMenuPanel.class])
      [((RadiusSettingsMenuPanel*)child).owner dismissChoices];
    else if ([child isKindOfClass:RadiusSettingsPopoverWindow.class])
      [((RadiusSettingsPopoverWindow*)child).owner performClose:nil];
  }
  return YES;
}
- (void)settingsGoBack:(id)sender {
  if (self.navigationIndex == 0) return;
  if (![self prepareForSettingsHistoryNavigation]) return;
  [self saveSettingsRoute]; self.navigationIndex--;
  [self applySettingsRoute:self.navigationHistory[self.navigationIndex]];
  InvokeActionCallback(JsonString(@{@"type":@"select-section",@"section":self.selectedPaneId}));
}
- (void)settingsGoForward:(id)sender {
  if (self.navigationIndex+1 >= self.navigationHistory.count) return;
  if (![self prepareForSettingsHistoryNavigation]) return;
  [self saveSettingsRoute]; self.navigationIndex++;
  [self applySettingsRoute:self.navigationHistory[self.navigationIndex]];
  InvokeActionCallback(JsonString(@{@"type":@"select-section",@"section":self.selectedPaneId}));
}
- (void)selectPane:(NSString*)paneId emitAction:(BOOL)emitAction {
  NSString* newPaneId = paneId ?: @"general";
  if (emitAction) {
    [self visitSettingsRoute:@{@"paneId":newPaneId}];
    InvokeActionCallback(JsonString(@{@"type":@"select-section",@"section":self.selectedPaneId}));
  } else if (![newPaneId isEqual:self.selectedPaneId]) {
    [self saveSettingsRoute]; self.selectedPaneId = newPaneId;
    self.syncDetail = @""; self.showingAppIcons=NO;
    self.selectedSpaceId = @""; self.creatingSpace = NO;
    self.showingProfileDetail = NO; self.creatingProfile = NO; self.showingChatDetail = NO;
    self.settingsSidebar.selectedPaneId = NativeString(SnapshotPane(self.snapshot,newPaneId)[@"parentPaneId"],newPaneId); [self.settingsSidebar synchronizeSelection];
    [self.scrollView.contentView scrollToPoint:NSMakePoint(0,-[self settingsContentTopInset])]; [self rebuildPaneContent];
    self.navigationHistory[self.navigationIndex] = [self currentSettingsRoute];
  }
}

#pragma mark - Pane Content

- (void)positionUpdateToast {
  if (!self.updateToast) return;
  if (!self.updateRow || ![self.selectedPaneId isEqual:@"general"]) {
    [self.updateToast removeFromSuperview];
    self.updateToast = nil;
    return;
  }
  NSRect row = [self.updateRow convertRect:self.updateRow.bounds toView:self.paneContainer];
  NSSize size = self.updateToast.frame.size;
  [self.updateToast setFrameOrigin:NSMakePoint(round(NSMidX(row) - size.width / 2), NSMinY(row) - size.height / 2)];
  [self.paneContainer addSubview:self.updateToast positioned:NSWindowAbove relativeTo:nil];
}

- (void)showUpToDateToast {
  if (!self.window.visible || !self.updateRow || ![self.selectedPaneId isEqual:@"general"]) return;
  [self.updateToast removeFromSuperview];
  NSString* message = @"Radius is up to date";
  NSTextField* label = [NSTextField labelWithString:message];
  label.font = [NSFont systemFontOfSize:14 weight:NSFontWeightMedium];
  label.textColor = NSColor.whiteColor;
  [label sizeToFit];
  CGFloat height = 28;
  NSView* toast = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 12 + 14 + 6 + label.frame.size.width + 12, height)];
  toast.wantsLayer = YES;
  toast.layer.backgroundColor = [NSColor colorWithWhite:0.25 alpha:0.98].CGColor;
  toast.layer.cornerRadius = 8;
  toast.layer.borderWidth = 0.5;
  toast.layer.borderColor = [NSColor colorWithWhite:1 alpha:0.25].CGColor;
  NSImageView* icon = [[NSImageView alloc] initWithFrame:NSMakeRect(12, 7, 14, 14)];
  icon.image = [NSImage imageWithSystemSymbolName:@"checkmark.circle" accessibilityDescription:nil];
  icon.contentTintColor = [NSColor colorWithWhite:0.86 alpha:1];
  [toast addSubview:icon];
  [label setFrameOrigin:NSMakePoint(32, round((height - label.frame.size.height) / 2))];
  [toast addSubview:label];
  self.updateToast = toast;
  [self positionUpdateToast];
  NSAccessibilityPostNotificationWithUserInfo(self.window, NSAccessibilityAnnouncementRequestedNotification, @{NSAccessibilityAnnouncementKey : message,
    NSAccessibilityPriorityKey : @(NSAccessibilityPriorityMedium)});
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    if (self.updateToast != toast) return;
    [NSAnimationContext
      runAnimationGroup:^(NSAnimationContext* context) {
        context.duration = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion ? 0 : RadiusInteractionDuration;
        toast.animator.alphaValue = 0;
      }
      completionHandler:^{
        [toast removeFromSuperview];
        if (self.updateToast == toast) self.updateToast = nil;
      }];
  });
}

- (void)rebuildPaneContent {
  self.updateRow = nil;
  NSMutableDictionary* segmentMotion = [NSMutableDictionary dictionary];
  RadiusSettingsCaptureSegmentMotion(self.paneContainer,segmentMotion);
  for (NSView* view in self.pageChrome.subviews.copy) [view removeFromSuperview];
  self.chatProviderListContainer = nil;
  self.chatProviderTableView = nil;
  self.chatProviderTableAgents = nil;
  self.chatProviderBottomBar = nil;
  self.chatDetailContainer = nil;
  if (self.appIconPicker) self.appIconPreviewId=self.appIconPicker.previewId;
  self.appIconPicker=nil;

  for (NSView* sub in self.paneContainer.subviews.copy) {
    if ([sub isKindOfClass:[MetalHeroView class]]) {
      [(MetalHeroView*)sub stopAnimation];
    }
    [sub removeFromSuperview];
  }

  NSDictionary* pane = SnapshotPane(self.snapshot, self.selectedPaneId ?: @"account");
  if (!pane) return;
  self.window.title = NativeString(pane[@"label"], @"Settings");

  NSString* kind = NativeString(pane[@"kind"], @"electron-fallback");
  NSString* paneId = NativeString(pane[@"id"], self.selectedPaneId ?: @"account");
  CGFloat inset = [self settingsContentTopInset];
  CGFloat previousInset = self.scrollView.contentInsets.top;
  NSPoint scrollOrigin = self.scrollView.contentView.bounds.origin;
  self.scrollView.contentInsets = NSEdgeInsetsMake(inset,0,0,0);
  self.scrollView.scrollerInsets = NSEdgeInsetsMake(inset,0,0,0);
  NSRect chromeFrame = self.pageChrome.frame;
  chromeFrame.origin.y += chromeFrame.size.height-inset; chromeFrame.size.height = inset;
  self.pageChrome.frame = chromeFrame;
  if (previousInset != inset) [self.scrollView.contentView scrollToPoint:NSMakePoint(scrollOrigin.x,scrollOrigin.y+previousInset-inset)];
  BOOL isChatPane = [kind isEqualToString:@"chat"] && self.showingChatDetail;
  self.scrollView.hasVerticalScroller = !isChatPane;
  self.scrollView.verticalScrollElasticity = isChatPane ? NSScrollElasticityNone : NSScrollElasticityAutomatic;

  if (pane[@"siteSearch"]) {
    CGFloat width = self.settingsViewportSize.width - 2 * RadiusSettingsPageInset;
    NSRect frame = NSMakeRect(RadiusSettingsPageInset, 10, width, 100);
    if (!self.searchSitesView || ![self.searchSitesView.catalog[@"profileId"] isEqual:pane[@"siteSearch"][@"profileId"]]) {
      self.searchSitesView = [[RadiusSearchSitesView alloc] initWithFrame:frame];
      __weak PreferencesWindowController* host = self;
      self.searchSitesView.send = ^(NSDictionary* change) {
        if ([change[@"type"] isEqual:@"edit-search-site"]) [host editSearchSite:change];
        else EmitActionPayload(change);
      };
      self.searchSitesView.resized = ^(CGFloat height) {
        PreferencesWindowController* owner = host;
        [owner.paneContainer setFrameSize:NSMakeSize(owner.settingsViewportSize.width, MAX(owner.settingsViewportSize.height, height + 28))];
        owner.scrollView.hasVerticalScroller = height + 28 > owner.settingsViewportSize.height;
      };
    }
    self.searchSitesView.frame = frame;
    [self.paneContainer addSubview:self.searchSitesView];
    [self.searchSitesView updateCatalog:pane[@"siteSearch"]];
    [self.searchSitesView arrangeSites];
  } else if ([kind isEqualToString:@"account"]) {
    [self renderAccountPane:pane];
  } else if ([kind isEqualToString:@"tabs"]) {
    [self renderTabsPane:pane];
  } else if ([kind isEqualToString:@"shortcuts"]) {
    [self renderShortcutsPane:pane];
  } else if ([kind isEqualToString:@"sync"]) {
    [self renderSyncPane:pane];
  } else if ([kind isEqualToString:@"spaces"]) {
    [self renderSpacesPane:pane];
  } else if ([kind isEqualToString:@"profiles"]) {
    [self renderProfilesPane:pane];
  } else if ([kind isEqualToString:@"chat"]) {
    [self renderChatPane:pane];
  } else if ([kind isEqualToString:@"about"]) {
    [self renderAboutPane:pane];
  } else if ([paneId isEqualToString:@"privacy"]) {
    [self renderDiaPrivacyPane:pane];
  } else if ([kind isEqualToString:@"rows"]) {
    [self renderRowsPane:pane];
  } else {
    [self renderFallbackPane:pane];
  }

  [self.paneContainer setFrameSize:NSMakeSize(
                                     self.settingsViewportSize.width,
                                     MAX(self.settingsViewportSize.height, self.paneContainer.frame.size.height))];

  self.scrollView.hasVerticalScroller = !isChatPane && self.paneContainer.frame.size.height > self.settingsViewportSize.height + 1.0;

  RadiusSettingsRestoreSegmentMotion(self.paneContainer,segmentMotion);
  [self positionUpdateToast];

  // The profile pane rebuild may have replaced the dot view that the colour
  // popover is anchored to; re-anchor it to the new dot so picking colours in
  // succession doesn't auto-dismiss the popover.
  [self rebindOpenProfileColorPopoverIfNeeded];
  [self rebindSpaceLook];
  if (self.spaceIconPopover.isShown && !self.spaceIconPopover.anchor.window) [self.spaceIconPopover performClose:nil];
  if (!self.navigationHistory.count) [self saveSettingsRoute];
  RadiusSettingsNavigationControl* navigation = [[RadiusSettingsNavigationControl alloc] initWithFrame:NSMakeRect(8,7,76,38)];
  navigation.back.target=self; navigation.back.action=@selector(settingsGoBack:);
  navigation.forward.target=self; navigation.forward.action=@selector(settingsGoForward:);
  navigation.back.toolTip = @"Back (⌘[)";
  navigation.forward.toolTip = @"Forward (⌘])";
  navigation.back.enabled=self.navigationIndex>0;
  navigation.forward.enabled=self.navigationIndex+1<self.navigationHistory.count;
  [self.pageChrome addSubview:navigation];
  NSTextField* title = [NSTextField labelWithString:self.window.title];
  title.font = [NSFont systemFontOfSize:15 weight:NSFontWeightSemibold]; title.textColor = NSColor.secondaryLabelColor;
  title.frame = NSMakeRect(90,17,self.pageChrome.bounds.size.width-150,20);
  [self.pageChrome addSubview:title]; self.pageChromeTitle = title; [self settingsScrollDidChange:nil];
}

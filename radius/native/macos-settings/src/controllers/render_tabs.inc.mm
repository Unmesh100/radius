#pragma mark - Rendering: Tabs

- (void)renderTabsPane:(NSDictionary*)pane {
  NSDictionary* tabs = NativeDictionary(pane[@"tabs"]) ?: @{};
  NSArray* appIcons=NativeArray(tabs[@"appIconOptions"]) ?: @[];
  if (self.showingAppIcons && appIcons.count) {
    self.window.title=@"App Icons";
    RadiusSettingsAppIconPicker* picker=[[RadiusSettingsAppIconPicker alloc] initWithFrame:NSMakeRect(20,20,self.paneContainer.bounds.size.width-40,416)];
    picker.autoresizingMask=NSViewWidthSizable; picker.previewId=self.appIconPreviewId; picker.options=appIcons;
    self.appIconPicker=picker; [self.paneContainer addSubview:picker];
    [self.paneContainer setFrameSize:NSMakeSize(self.paneContainer.bounds.size.width,MAX(456,self.settingsViewportSize.height))];
    [self.window makeFirstResponder:picker]; return;
  }
  NSArray* rows = NativeArray(pane[@"rows"]) ?: @[];
  CGFloat width = self.paneContainer.bounds.size.width;
  CGFloat y = RadiusSettingsPageInset;
  if (rows.count) {
    FlippedView* page = self.paneContainer;
    RadiusSettingsPageView* settings = [[RadiusSettingsPageView alloc] initWithFrame:NSMakeRect(0,0,width,0)];
    self.paneContainer = settings; [self renderRowsPane:@{@"rows":rows}]; self.paneContainer = page;
    [page addSubview:settings];
    // Measure actual groups rather than accumulating the renderer's trailing inset.
    CGFloat lastContentBottom = 0;
    for (NSView* view in settings.subviews) lastContentBottom = MAX(lastContentBottom,NSMaxY(view.frame));
    y = lastContentBottom + RadiusSettingsSectionGap;
  }
  if (appIcons.count) {
    RadiusSettingsGroupView* group=RadiusSettingsGroup(NSMakeRect(20,y,width-40,60),YES); [self.paneContainer addSubview:group];
    RadiusSettingsDisclosureButton* link=[RadiusSettingsDisclosureButton buttonWithTitle:@"App Icons" target:self action:@selector(openAppIcons:)];
    link.frame=group.bounds; link.accessibilityLabel=@"App Icons"; link.detail=@"Choose an icon";
    for (NSDictionary* icon in appIcons) if ([icon[@"selected"] boolValue]) link.detail=NativeString(icon[@"label"],@"Default");
    link.accessibilityValue=link.detail; link.accessibilityHelp=@"Browse and choose an app icon"; [group addSubview:link]; y+=80;
  }
  [self.paneContainer setFrameSize:NSMakeSize(width,MAX(y,self.settingsViewportSize.height))];
}

- (void)openAppIcons:(id)sender {
  [self visitSettingsRoute:@{@"paneId":@"appearance",@"appIcons":@YES}];
}

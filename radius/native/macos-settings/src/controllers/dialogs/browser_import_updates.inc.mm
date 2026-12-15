- (BOOL)showBrowserImportProgressWithData:(NSDictionary*)data {
  BrowserImportDialogHelper* helper = self.browserImportDialogHelper;
  NSPanel* panel = self.browserImportPanel;
  if (!helper || !panel) return NO;

  BOOL includeSecrets = [DictionaryValue(data, @"includeSecrets") respondsToSelector:@selector(boolValue)]
                          ? [DictionaryValue(data, @"includeSecrets") boolValue]
                          : NO;
  NSArray<NSString*>* importItemIds = NativeArray(DictionaryValue(data, @"importItemIds"));
  NSArray<NSDictionary*>* importItems = NativeArray(DictionaryValue(data, @"importItems"));
  NSString* browserId = helper.selectedBrowserIds.firstObject;
  if (importItems && browserId.length > 0) {
    // The permission screen may have been built before any Chrome profiles
    // were readable. Populate the progress details from the completed scan.
    helper.browserImportItems[browserId] = importItems;
  }
  if([NativeString(DictionaryValue(data,@"stage"),@"") isEqual:@"keychain"]){
    if(!helper.embeddedInNux||!helper.passwordContent)return NO;
    [helper showNuxKeychainPreparation];
  }else [helper showImportProgressWithPasswords:includeSecrets importItemIds:importItemIds];
  [panel makeKeyAndOrderFront:nil];
  return YES;
}

- (BOOL)showBrowserImportOverwriteConfirmationWithData:(NSDictionary*)data {
  BrowserImportDialogHelper* helper = self.browserImportDialogHelper;
  NSPanel* panel = self.browserImportPanel;
  if (!helper || !panel) return NO;

  NSArray<NSString*>* profileNames = NativeArray(DictionaryValue(data, @"profileNames"));
  NSString* targetAppName = NativeString(DictionaryValue(data, @"targetAppName"), @"Radius");
  return [helper showOverwriteConfirmationWithProfileNames:profileNames ?: @[]
                                                   inPanel:panel
                                             targetAppName:targetAppName];
}

- (void)cancelBrowserImportDialogForOwner:(NSString*)owner completion:(void (^)(BOOL))completion {
  BrowserImportDialogHelper* helper = self.browserImportDialogHelper;
  if (!owner.length || ![helper.importOwnerId isEqualToString:owner]) {
    completion(NO);
    return;
  }
  [helper requestImportCancellation];
  [self drainCancelledBrowserImport:helper completion:completion];
}

- (void)drainCancelledBrowserImport:(BrowserImportDialogHelper*)helper completion:(void (^)(BOOL))completion {
  // Poll only the captured helper. A newer wizard or foreign modal is untouched.
  [helper requestImportCancellation];
  if (![helper importCancellationDrained]) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10*NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      [self drainCancelledBrowserImport:helper completion:completion];
    });
    return;
  }
  if (self.browserImportDialogHelper == helper) [self closeBrowserImportDialog];
  completion(YES);
}

- (BOOL)closeBrowserImportDialog {
  NSPanel* panel = self.browserImportPanel;
  BrowserImportDialogHelper* helper = self.browserImportDialogHelper;
  if (helper.importFlowView) {
    [helper.importFlowView stopAnimation];
  }
  self.browserImportPanel = nil;
  self.browserImportDialogHelper = nil;
  if (!panel) return NO;
  RadiusNuxWindowController* nuxController = [RadiusNuxWindowController sharedController];
  if (nuxController.panel == panel) {
    return [nuxController dismissImportContentAnimated:YES closeWindow:NO];
  }
  [panel orderOut:nil];
  [panel close];
  return YES;
}

- (void)deviceCodeCopyAndOpen:(NSButton*)sender {
  NSString* code = objc_getAssociatedObject(sender, "deviceCode");
  NSString* url = objc_getAssociatedObject(sender, "deviceUrl");

  if (code.length > 0) {
    [[NSPasteboard generalPasteboard] clearContents];
    [[NSPasteboard generalPasteboard] setString:code forType:NSPasteboardTypeString];
  }
  if (url.length > 0) {
    [[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:url]];
  }

  NSWindow* sheet = sender.window;
  if (sheet && self.window) {
    [self.window endSheet:sheet];
  }
}

- (void)deviceCodeCopyOnly:(NSButton*)sender {
  NSString* code = objc_getAssociatedObject(sender, "deviceCode");
  if (code.length > 0) {
    [[NSPasteboard generalPasteboard] clearContents];
    [[NSPasteboard generalPasteboard] setString:code forType:NSPasteboardTypeString];
  }
  // Brief visual feedback: change title to show copied
  NSString* originalTitle = sender.title;
  sender.title = @"Copied!";
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1.0 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    sender.title = originalTitle;
  });
}

- (void)deviceCodeClose:(NSButton*)sender {
  NSWindow* sheet = sender.window;
  if (sheet && self.window) {
    [self.window endSheet:sheet];
  }
}

- (void)windowWillClose:(NSNotification*)notification {
  [self.updateToast removeFromSuperview];
  self.updateToast = nil;
  NSWindow* returnWindow = self.shortcutReturnWindow;
  NSResponder* returnResponder = self.shortcutReturnResponder;
  BOOL restoreFocus = self.shortcutReference && returnWindow.visible;
  self.shortcutReturnWindow = nil;
  self.shortcutReturnResponder = nil;
  self.shortcutReference = NO;
  InvokeCloseCallback();
  if (restoreFocus) {
    [returnWindow makeKeyAndOrderFront:nil];
    if (returnResponder) [returnWindow makeFirstResponder:returnResponder];
  }
}

@end

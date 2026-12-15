#pragma mark - PreferencesWindowController

@interface PreferencesWindowController : NSWindowController <NSWindowDelegate, NSTextFieldDelegate, NSSearchFieldDelegate, NSPopoverDelegate, NSTableViewDataSource, NSTableViewDelegate, ShortcutListNavigationDelegate>

@property(nonatomic, strong) NSDictionary* snapshot;
@property(nonatomic, strong) NSString* selectedPaneId;
@property(nonatomic, strong) NSScrollView* scrollView;
@property(nonatomic, strong) FlippedView* paneContainer;
@property(nonatomic, strong) RadiusSettingsSidebarView* settingsSidebar;
@property(nonatomic, strong) NSView* pageChrome;
@property(nonatomic, strong) RadiusSearchSitesView* searchSitesView;
@property(nonatomic, weak) NSView* updateRow;
@property(nonatomic, strong) NSView* updateToast;
@property(nonatomic, weak) NSTextField* pageChromeTitle;
@property(nonatomic, strong) NSMutableArray<NSDictionary*>* navigationHistory;
@property(nonatomic) NSUInteger navigationIndex;
@property(nonatomic) BOOL showingAppIcons;
@property(nonatomic, weak) RadiusSettingsAppIconPicker* appIconPicker;
@property(nonatomic, copy) NSString* appIconPreviewId;
@property(nonatomic, copy) NSString* syncDetail;
@property(nonatomic, strong) id navigationKeyMonitor;
@property(nonatomic, weak) NSView* accountIdentityCard;
@property(nonatomic, weak) NSView* accountAppearanceCard;
@property(nonatomic, strong) NSArray<NSView*>* accountIdentitySeparators;
@property(nonatomic, weak) NSSegmentedControl* appearancePicker;
@property(nonatomic, strong) NSString* selectedProfileId;
@property(nonatomic, copy) NSString* selectedSpaceId;
@property(nonatomic) BOOL creatingSpace;
@property(nonatomic, copy) NSString* spaceDraftName;
@property(nonatomic, strong) NSDictionary* spaceDraftLook;
@property(nonatomic, copy) NSString* spaceDraftIcon;
@property(nonatomic, strong) RadiusSettingsPopover* spaceIconPopover;
@property(nonatomic, strong) RadiusSettingsPopover* spaceLookPopover;
@property(nonatomic, strong) RadiusSettingsColorEditor* spaceLookEditor;
@property(nonatomic, weak) RadiusSettingsLookSwatch* spaceLookAnchor;
@property(nonatomic, copy) NSString* spaceLookEditingId;
@property(nonatomic, copy) NSString* spaceDraftProfileId;
@property(nonatomic, copy) NSString* spaceDraftColorId;
@property(nonatomic, weak) NSTextField* spaceNameField;
@property(nonatomic, weak) NSButton* spaceCreateButton;
@property(nonatomic, assign) BOOL profileSelectionCleared;
@property(nonatomic) BOOL showingProfileDetail;
@property(nonatomic) BOOL creatingProfile;
@property(nonatomic, copy) NSString* profileDraftName;
@property(nonatomic, weak) NSTextField* profileNameField;
@property(nonatomic, weak) NSButton* profileCreateButton;
@property(nonatomic) BOOL showingChatDetail;
@property(nonatomic, strong) NSPanel* profileSheet;
@property(nonatomic, strong) NSTextField* profileSheetInput;
@property(nonatomic, strong) NSButton* profileSheetConfirmButton;
@property(nonatomic, strong) NSString* profileSheetMode;
@property(nonatomic, strong) NSDictionary* profileSheetProfileItem;
@property(nonatomic, strong) NSNumber* profileSheetSourceWindowId;
@property(nonatomic, strong) NSPopover* profileColorPopover;
@property(nonatomic, strong) NSPanel* browserImportPanel;
@property(nonatomic, strong) BrowserImportDialogHelper* browserImportDialogHelper;
// Profile id whose colour-picker popover is currently shown. Tracked so the
// popover can be re-anchored to the freshly-rebuilt dot view after a snapshot
// refresh (e.g. after the user picks a colour and the rebuild tears down and
// recreates the row).
@property(nonatomic, copy) NSString* profileColorPopoverProfileId;
// The view the popover is anchored to. Stored explicitly because NSPopover
// does not expose its positioningView publicly. We anchor to a stable
// container (window contentView) so the popover survives row rebuilds and
// can be repositioned via positioningRect without close/reopen flicker.
@property(nonatomic, weak) NSView* profileColorPopoverAnchorView;
@property(nonatomic, strong) FlippedView* chatPaneView;
@property(nonatomic, strong) NSTextField* chatDefaultHeader;
@property(nonatomic, strong) NSPopUpButton* chatDefaultPopup;
@property(nonatomic, strong) NSTextField* chatConnectHeader;
@property(nonatomic, strong) FlippedView* chatAgentsGroup;
@property(nonatomic, strong) NSArray<NSString*>* chatAgentOrder;
@property(nonatomic, strong) NSMutableDictionary<NSString*, ChatAgentRowView*>* chatAgentRowViews;
@property(nonatomic, copy) NSString* selectedChatAgentId;
@property(nonatomic, weak) FlippedView* chatProviderListContainer;
@property(nonatomic, weak) NSTableView* chatProviderTableView;
@property(nonatomic, strong) NSArray<NSDictionary*>* chatProviderTableAgents;
@property(nonatomic, weak) FlippedView* chatProviderBottomBar;
@property(nonatomic, weak) FlippedView* chatDetailContainer;
@property(nonatomic, strong) NSMutableDictionary<NSString*, NSString*>* selectedChatSetupLaneIds;
@property(nonatomic, strong) NSPopover* chatAdvancedSetupHelpPopover;
@property(nonatomic, assign) BOOL updatingChatProviderTableSelection;
@property(nonatomic, copy) NSString* selectedShortcutCommandId;
@property(nonatomic, copy) NSString* selectedShortcutCategory;
@property(nonatomic, copy) NSString* shortcutSearchQuery;
@property(nonatomic, strong) NSTextField* shortcutSearchField;
@property(nonatomic) BOOL shortcutReference;
@property(nonatomic, weak) NSWindow* shortcutReturnWindow;
@property(nonatomic, weak) NSResponder* shortcutReturnResponder;
@property(nonatomic, strong) RadiusSettingsQuestionPanel* shortcutResetPanel;
@property(nonatomic, strong) RadiusSettingsQuestionPanel* spaceDeletePanel;
@property(nonatomic, weak) ShortcutListView* shortcutListView;

+ (instancetype)sharedController;
- (BOOL)showWithSnapshotJson:(NSString*)snapshotJson;
- (BOOL)updateWithSnapshotJson:(NSString*)snapshotJson;
- (BOOL)updateAppearanceWithJson:(NSString*)appearanceJson;
- (BOOL)focus;
- (BOOL)closeWindowController;
- (void)refreshAccountAppearanceSurfaces;
- (CGFloat)settingsContentTopInset;
- (NSSize)settingsViewportSize;
- (void)settingsScrollDidChange:(NSNotification*)notification;
- (NSDictionary*)currentSettingsRoute;
- (void)visitSettingsRoute:(NSDictionary*)route;
- (BOOL)handleSettingsNavigationKeyEvent:(NSEvent*)event;
- (void)selectAppearancePreference:(NSString*)preference;
- (BOOL)showDeviceCodeDialog:(NSString*)code url:(NSString*)url;
- (NSDictionary*)showBrowserImportDialogWithData:(NSDictionary*)data;
- (BOOL)showBrowserImportProgressWithData:(NSDictionary*)data;
- (BOOL)showBrowserImportOverwriteConfirmationWithData:(NSDictionary*)data;
- (BOOL)closeBrowserImportDialog;
- (void)cancelBrowserImportDialogForOwner:(NSString*)owner completion:(void (^)(BOOL))completion;
- (void)drainCancelledBrowserImport:(BrowserImportDialogHelper*)helper completion:(void (^)(BOOL))completion;
- (void)renderAccountPane:(NSDictionary*)pane;
- (void)renderTabsPane:(NSDictionary*)pane;
- (void)renderChatPane:(NSDictionary*)pane;
- (BOOL)applyChatPaneSnapshotIfPossible:(NSDictionary*)pane;
- (void)rebuildShortcutResultsForPane:(NSDictionary*)pane;
- (void)renderShortcutsPane:(NSDictionary*)pane;
- (void)showCreateProfilePage:(id)sender;
- (void)commitInlineProfileName:(NSTextField*)sender;
- (void)renderSyncPane:(NSDictionary*)pane;
- (void)renderSpacesPane:(NSDictionary*)pane;
- (void)rebindSpaceLook;
- (void)commitInlineSpaceName:(NSTextField*)sender;
- (void)renderProfilesPane:(NSDictionary*)pane;
- (void)editSearchSite:(NSDictionary*)payload;
- (void)renderRowsPane:(NSDictionary*)pane;
- (void)renderFallbackPane:(NSDictionary*)pane;
- (void)renderAboutPane:(NSDictionary*)pane;
- (void)renderDiaPrivacyPane:(NSDictionary*)pane;
- (void)renderResilientChatPaneWithPlaceholder:(NSString*)placeholder
                                  popupEnabled:(BOOL)popupEnabled
                           defaultAgentOptions:(NSArray<NSDictionary*>*)defaultAgentOptions
                                     agentRows:(NSArray<NSDictionary*>*)agentRows;
- (NSButton*)makePrimaryActionButton:(NSString*)title action:(SEL)action;
- (void)defaultChatAgentSelectionChanged:(NSPopUpButton*)sender;
- (void)selectActiveChatSetupLaneFromSegment:(NSSegmentedControl*)sender;
- (void)selectChatSetupLaneFromSegment:(NSSegmentedControl*)sender;
- (void)showChatAdvancedSetupHelp:(NSButton*)sender;
- (void)openChatAdvancedSetupDocs:(NSButton*)sender;
- (void)saveChatApiKeyFromButton:(NSButton*)sender;
- (void)removeChatApiKeyFromButton:(NSButton*)sender;
- (void)saveChatApiKeyFromTextField:(NSTextField*)sender;
- (void)selectShortcutCommandFromButton:(id)sender;
- (NSArray<NSDictionary*>*)visibleShortcutCommandsForPane:(NSDictionary*)pane;
- (void)focusShortcutListAfterRebuild;
- (void)selectShortcutCategoryFromPopup:(NSPopUpButton*)sender;
- (void)selectShortcutCategoryFromMenuItem:(NSMenuItem*)sender;
- (void)showShortcutCategoryMenu:(NSButton*)sender;
- (void)showShortcutOverflowMenu:(NSButton*)sender;
- (void)showShortcutConflictPolicyMenu:(NSButton*)sender;
- (void)clearSelectedShortcut:(id)sender;
- (void)resetSelectedShortcut:(id)sender;
- (void)settingsPopupSelectionChanged:(NSPopUpButton*)sender;
- (void)settingsSegmentSelectionChanged:(NSSegmentedControl*)sender;
- (void)settingsValueChanged:(NSControl*)sender;
- (NSImage*)settingsMenuIconImageForOption:(NSDictionary*)option label:(NSString*)label;
- (NSImage*)settingsMenuIconImageForAgentLogo:(NSString*)agentId label:(NSString*)label;
- (NSImage*)settingsMenuIconImageFromSourceImage:(NSImage*)sourceImage
                                           label:(NSString*)label
                                   plateColorHex:(NSString*)plateColorHex;
- (NSRect)contentRectByTrimmingTransparentPadding:(NSImage*)image;

@end

@implementation PreferencesWindowController

+ (instancetype)sharedController {
  static PreferencesWindowController* instance = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{ instance = [[PreferencesWindowController alloc] init]; });
  return instance;
}

- (instancetype)init {
  const CGFloat settingsContentWidth = 580.0 + RadiusSettingsSidebarWidth;
  const CGFloat settingsContentHeight = 540.0;
  NSWindow* window = [[NSWindow alloc]
    initWithContentRect:NSMakeRect(0, 0, settingsContentWidth, settingsContentHeight)
              styleMask:(NSWindowStyleMaskTitled |
                          NSWindowStyleMaskClosable |
                          NSWindowStyleMaskMiniaturizable |
                          NSWindowStyleMaskFullSizeContentView)
                backing:NSBackingStoreBuffered
                  defer:NO];

  self = [super initWithWindow:window];
  if (!self) return nil;

  window.title = @"Settings";
  window.minSize = NSMakeSize(settingsContentWidth, settingsContentHeight);
  window.maxSize = NSMakeSize(settingsContentWidth, settingsContentHeight);
  window.releasedWhenClosed = NO;
  window.delegate = self;
  window.titleVisibility = NSWindowTitleHidden;
  window.titlebarAppearsTransparent = YES;
  window.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
  window.backgroundColor = NSColor.controlBackgroundColor;

  // Full-size content includes the native titlebar region. Use the actual
  // content bounds, not the pre-style contentRect, to reach the top edge.
  CGFloat surfaceHeight = window.contentView.bounds.size.height;
  self.settingsSidebar = [[RadiusSettingsSidebarView alloc]
    initWithFrame:NSMakeRect(0, 0, RadiusSettingsSidebarWidth, surfaceHeight)
         topInset:RadiusSettingsSidebarTopInset];
  self.settingsSidebar.autoresizingMask = NSViewHeightSizable;
  __weak PreferencesWindowController* weakSelf = self;
  // Intercept before the Electron application menu can route these chords to
  // the browser. Scope by event window, including settings-owned child panels.
  self.navigationKeyMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent*(NSEvent* event) {
    return [weakSelf handleSettingsNavigationKeyEvent:event] ? nil : event;
  }];
  self.settingsSidebar.onSelect = ^(NSString* paneId) {
    [weakSelf selectPane:paneId emitAction:YES];
  };
  [window.contentView addSubview:self.settingsSidebar];
  self.chatAgentOrder = @[ @"codex" ];
  self.chatAgentRowViews = [NSMutableDictionary dictionary];
  self.selectedChatSetupLaneIds = [NSMutableDictionary dictionary];
  self.selectedShortcutCategory = @"all";
  self.shortcutSearchQuery = @"";

  CGFloat pageHeight = surfaceHeight - RadiusSettingsChromeHeight;
  RadiusSettingsPageChromeView* pageDragArea = [[RadiusSettingsPageChromeView alloc] initWithFrame:
    NSMakeRect(RadiusSettingsSidebarWidth, pageHeight, settingsContentWidth - RadiusSettingsSidebarWidth, RadiusSettingsChromeHeight)];
  self.pageChrome = pageDragArea;
  pageDragArea.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
  [window.contentView addSubview:pageDragArea];
  self.scrollView = [[RadiusSettingsOverlayScrollView alloc] initWithFrame:
    NSMakeRect(RadiusSettingsSidebarWidth, 0, settingsContentWidth - RadiusSettingsSidebarWidth, surfaceHeight)];
  self.scrollView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  self.scrollView.hasVerticalScroller = YES;
  self.scrollView.autohidesScrollers = YES;
  self.scrollView.scrollerStyle = NSScrollerStyleOverlay;
  self.scrollView.drawsBackground = NO;
  // Explicit insets allow content to pass underneath the overlaid chrome.
  self.scrollView.automaticallyAdjustsContentInsets = NO;
  self.scrollView.contentInsets = NSEdgeInsetsMake(RadiusSettingsChromeHeight,0,0,0);
  self.scrollView.scrollerInsets = NSEdgeInsetsMake(RadiusSettingsChromeHeight,0,0,0);

  FlippedView* docView = [[RadiusSettingsPageView alloc] initWithFrame:NSMakeRect(0, 0, settingsContentWidth - RadiusSettingsSidebarWidth, pageHeight)];
  docView.autoresizingMask = NSViewWidthSizable;
  self.scrollView.documentView = docView;
  self.paneContainer = docView;

  [window.contentView addSubview:self.scrollView positioned:NSWindowBelow relativeTo:pageDragArea];
  [self.scrollView.contentView scrollToPoint:NSMakePoint(0,-RadiusSettingsChromeHeight)];
  self.scrollView.contentView.postsBoundsChangedNotifications = YES;
  [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(settingsScrollDidChange:) name:NSViewBoundsDidChangeNotification object:self.scrollView.contentView];

  return self;
}

- (void)dealloc {
  if (_navigationKeyMonitor) [NSEvent removeMonitor:_navigationKeyMonitor];
  [NSNotificationCenter.defaultCenter removeObserver:self];
}

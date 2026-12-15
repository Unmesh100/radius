@interface RadiusSearchSiteAlert : NSAlert
@property(nonatomic, copy) NSDictionary* (^saveChanges)(void);
@end

@implementation RadiusSearchSiteAlert
- (void)save:(id)sender {
  NSDictionary* result = self.saveChanges();
  if ([result[@"success"] boolValue]) {
    [self.window.sheetParent endSheet:self.window returnCode:NSAlertFirstButtonReturn];
  } else {
    self.informativeText = NativeString(result[@"error"], @"Unable to save this site. Please try again.");
    [self layout];
  }
}
@end

@interface RadiusSiteAliasField : NSTextField
@end

@implementation RadiusSiteAliasField
- (NSRect)focusRingMaskBounds {
  return self.bounds;
}
- (void)drawFocusRingMask {
  [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:5 yRadius:5] fill];
}
@end

// Keep the editable alias controls alive while filtering or receiving Settings snapshots.
@interface RadiusSearchSiteRow : FlippedView
@property(nonatomic, strong) NSDictionary* site;
@property(nonatomic, strong) NSTextField* name;
@property(nonatomic, strong) NSTextField* alias;
@property(nonatomic, strong) NSSwitch* toggle;
@property(nonatomic, strong) NSImageView* icon;
@end
@implementation RadiusSearchSiteRow
@end

@interface RadiusSearchSitesView : FlippedView <NSTextFieldDelegate>
@property(nonatomic, copy) void (^send)(NSDictionary*);
@property(nonatomic, copy) void (^resized)(CGFloat);
@property(nonatomic, strong) NSDictionary* catalog;
@property(nonatomic, strong) NSTextField* filter;
@property(nonatomic, strong) RadiusSettingsGroupView* group;
@property(nonatomic, strong) NSPopUpButton* shortcut;
@property(nonatomic, strong) NSMutableArray<RadiusSearchSiteRow*>* rows;
@property(nonatomic, strong) NSButton* add;
@property(nonatomic, strong) NSTextField* empty;
- (void)updateCatalog:(NSDictionary*)catalog;
@end

@implementation RadiusSearchSitesView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  _rows = [NSMutableArray array];
  NSTextField* title = [NSTextField labelWithString:@"Sites"];
  title.font = [NSFont boldSystemFontOfSize:title.font.pointSize];
  title.frame = NSMakeRect(10, 8, 140, 19);
  [self addSubview:title];
  _filter = [[NSTextField alloc] initWithFrame:NSMakeRect(frame.size.width - 150, 2, 140, 25)];
  _filter.placeholderString = @"Filter";
  _filter.accessibilityLabel = @"Filter sites";
  _filter.bezelStyle = NSTextFieldRoundedBezel;
  _filter.autoresizingMask = NSViewMinXMargin;
  _filter.delegate = self;
  [self addSubview:_filter];
  _group = RadiusSettingsGroup(NSMakeRect(0, 36, frame.size.width, 100), YES);
  [self addSubview:_group];
  NSImageView* keyboard = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:@"keyboard" accessibilityDescription:nil]];
  keyboard.contentTintColor = NSColor.secondaryLabelColor;
  keyboard.frame = NSMakeRect(10, 18, 20, 18);
  [_group addSubview:keyboard];
  NSTextField* label = [NSTextField labelWithString:@"Keyboard shortcut"];
  label.frame = NSMakeRect(40, 9, 180, 18);
  [_group addSubview:label];
  NSTextField* detail = [NSTextField labelWithString:@"After a site's alias in the field"];
  detail.textColor = NSColor.secondaryLabelColor;
  detail.frame = NSMakeRect(40, 28, 210, 18);
  [_group addSubview:detail];
  _shortcut = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:NO];
  [_shortcut addItemsWithTitles:@[ @"Space or Tab", @"Tab" ]];
  _shortcut.bordered = NO;
  _shortcut.alignment = NSTextAlignmentRight;
  _shortcut.accessibilityLabel = @"Keyboard shortcut";
  _shortcut.target = self;
  _shortcut.action = @selector(shortcutChanged:);
  [_group addSubview:_shortcut];
  _empty = [NSTextField labelWithString:@"No matching sites"];
  _empty.textColor = NSColor.secondaryLabelColor;
  [_group addSubview:_empty];
  _add = [NSButton buttonWithTitle:@"Add Site…" target:self action:@selector(editSite:)];
  [_group addSubview:_add];
  return self;
}

- (void)emit:(NSDictionary*)change {
  NSMutableDictionary* payload = [change mutableCopy];
  payload[@"profileId"] = self.catalog[@"profileId"];
  self.send(payload);
}
- (void)shortcutChanged:(id)sender {
  [self emit:@{@"type" : @"set-site-search-space", @"value" : @(self.shortcut.indexOfSelectedItem == 0)}];
}
- (void)editSite:(id)sender {
  NSDictionary* site = [sender isKindOfClass:NSMenuItem.class] ? [(NSMenuItem*)sender representedObject] : nil;
  [self emit:site ? @{@"type" : @"edit-search-site", @"site" : site} : @{@"type" : @"edit-search-site"}];
}
- (void)removeSite:(NSMenuItem*)sender {
  [self emit:@{@"type" : @"remove-search-site", @"id" : sender.representedObject[@"id"]}];
}
- (void)toggleFromMenu:(NSMenuItem*)sender {
  NSDictionary* site = sender.representedObject;
  [self emit:@{@"type" : @"set-site-enabled", @"id" : site[@"id"], @"enabled" : @(![site[@"enabled"] boolValue])}];
}
- (void)toggleSite:(NSSwitch*)sender {
  RadiusSearchSiteRow* row = (RadiusSearchSiteRow*)sender.superview;
  row.alphaValue = sender.state == NSControlStateValueOn ? 1 : 0.55;
  [self emit:@{@"type" : @"set-site-enabled", @"id" : row.site[@"id"], @"enabled" : @(sender.state == NSControlStateValueOn)}];
}
- (void)commitAlias:(NSTextField*)field {
  RadiusSearchSiteRow* row = (RadiusSearchSiteRow*)field.superview;
  NSString* word = [[field.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
  field.stringValue = word;
  if ([word isEqual:row.site[@"alias"]]) return;
  NSString* error = nil;
  if (word.length && ![word rangeOfString:@"^[\\p{L}\\p{N}._-]{1,64}$" options:NSRegularExpressionSearch].length) error = @"Enter a single-word alias.";
  for (RadiusSearchSiteRow* other in self.rows) {
    if (other != row && word.length && [other.site[@"keywords"] containsObject:word]) error = @"That alias belongs to another site.";
  }
  if (error) {
    field.stringValue = row.site[@"alias"];
    NSAlert* alert = [[NSAlert alloc] init];
    alert.messageText = error;
    [alert beginSheetModalForWindow:self.window completionHandler:nil];
    return;
  }
  [self emit:@{@"type" : @"set-site-alias", @"id" : row.site[@"id"], @"alias" : word}];
}
- (void)controlTextDidEndEditing:(NSNotification*)note {
  if (note.object != self.filter) [self commitAlias:note.object];
}
- (void)controlTextDidChange:(NSNotification*)note {
  if (note.object == self.filter) [self arrangeSites];
}
- (BOOL)control:(NSControl*)control textView:(NSTextView*)editor doCommandBySelector:(SEL)command {
  if (control == self.filter || (command != @selector(insertTab:) && command != @selector(insertBacktab:))) return NO;
  NSArray* visible = [self.rows filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(RadiusSearchSiteRow* row, NSDictionary* bindings) { return !row.hidden; }]];
  NSInteger index = [visible indexOfObjectIdenticalTo:control.superview];
  if (index == NSNotFound || !visible.count) return NO;
  NSInteger count = visible.count;
  RadiusSearchSiteRow* next = visible[(index + count + (command == @selector(insertTab:) ? 1 : -1)) % count];
  [self.window makeFirstResponder:next.alias];
  return YES;
}
- (RadiusSearchSiteRow*)makeRow {
  RadiusSearchSiteRow* row = [[RadiusSearchSiteRow alloc] initWithFrame:NSZeroRect];
  RadiusSettingsDividerView* divider = [[RadiusSettingsDividerView alloc] initWithFrame:NSZeroRect];
  [row addSubview:divider];
  row.icon = [[NSImageView alloc] initWithFrame:NSMakeRect(10, 12, 20, 20)];
  row.icon.wantsLayer = YES;
  row.icon.layer.cornerRadius = 4;
  row.icon.layer.masksToBounds = YES;
  [row addSubview:row.icon];
  row.name = [NSTextField labelWithString:@""];
  row.name.lineBreakMode = NSLineBreakByTruncatingTail;
  [row addSubview:row.name];
  row.alias = [[RadiusSiteAliasField alloc] initWithFrame:NSZeroRect];
  row.alias.bezeled = NO;
  row.alias.drawsBackground = NO;
  row.alias.placeholderString = @"Alias";
  row.alias.delegate = self;
  [row addSubview:row.alias];
  row.toggle = [[NSSwitch alloc] initWithFrame:NSZeroRect];
  row.toggle.controlSize = NSControlSizeMini;
  row.toggle.target = self;
  row.toggle.action = @selector(toggleSite:);
  [row addSubview:row.toggle];
  row.menu = [[NSMenu alloc] init];
  NSMenuItem* edit = [row.menu addItemWithTitle:@"Change Search Address…" action:@selector(editSite:) keyEquivalent:@""];
  edit.target = self;
  NSMenuItem* toggle = [row.menu addItemWithTitle:@"Turn Off" action:@selector(toggleFromMenu:) keyEquivalent:@""];
  toggle.target = self;
  NSMenuItem* remove = [row.menu addItemWithTitle:@"Remove" action:@selector(removeSite:) keyEquivalent:@""];
  remove.target = self;
  [self.group addSubview:row];
  return row;
}
- (void)updateCatalog:(NSDictionary*)catalog {
  if ([catalog isEqual:self.catalog]) return;
  self.catalog = catalog;
  [self.shortcut selectItemAtIndex:[catalog[@"space"] boolValue] ? 0 : 1];
  NSArray* sites = catalog[@"sites"];
  if (![[self.rows valueForKeyPath:@"site.id"] isEqual:[sites valueForKey:@"id"]]) {
    for (NSView* row in self.rows) [row removeFromSuperview];
    [self.rows removeAllObjects];
    for (NSDictionary* site in sites) [self.rows addObject:[self makeRow]];
  }
  for (NSUInteger i = 0; i < sites.count; i++) {
    NSDictionary* site = sites[i];
    RadiusSearchSiteRow* row = self.rows[i];
    if ([site isEqual:row.site]) continue;
    if (!row.site || ![row.site[@"iconPath"] isEqual:site[@"iconPath"]]) {
      row.icon.image = site[@"iconPath"] ? [[NSImage alloc] initWithContentsOfFile:site[@"iconPath"]] : nil;
      if (!row.icon.image) row.icon.image = [NSImage imageWithSystemSymbolName:@"globe" accessibilityDescription:nil];
    }
    if (!row.alias.currentEditor) row.alias.stringValue = site[@"alias"];
    row.site = site;
    for (NSMenuItem* item in row.menu.itemArray) item.representedObject = site;
    [row.menu itemAtIndex:1].title = [site[@"enabled"] boolValue] ? @"Turn Off" : @"Turn On";
    [row.menu itemAtIndex:2].hidden = ![site[@"removable"] boolValue];
    row.name.stringValue = site[@"name"];
    row.toolTip = site[@"home"];
    row.alias.accessibilityLabel = [NSString stringWithFormat:@"%@ alias", site[@"name"]];
    row.toggle.accessibilityLabel = site[@"name"];
    row.toggle.state = [site[@"enabled"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
    row.alphaValue = [site[@"enabled"] boolValue] ? 1 : 0.55;
  }
  [self arrangeSites];
}
- (void)arrangeSites {
  CGFloat width = self.bounds.size.width;
  CGFloat y = 55;
  NSString* needle = [[self.filter.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] lowercaseString];
  self.shortcut.frame = NSMakeRect(width - 135, 14, 125, 26);
  for (RadiusSearchSiteRow* row in self.rows) {
    NSDictionary* site = row.site;
    BOOL match = !needle.length || [site[@"name"] localizedCaseInsensitiveContainsString:needle] || [[NSURL URLWithString:site[@"home"]].host localizedCaseInsensitiveContainsString:needle];
    if (!match)
      for (NSString* keyword in site[@"keywords"])
        if ([keyword hasPrefix:needle]) {
          match = YES;
          break;
        }
    row.hidden = !match;
    if (!match) continue;
    row.frame = NSMakeRect(0, y, width, 45);
    row.subviews.firstObject.frame = NSMakeRect(10, 0, width - 20, 1);
    row.name.frame = NSMakeRect(40, 13, MAX(1, width - 210), 19);
    row.alias.frame = NSMakeRect(width - 155, 12, 99, 21);
    row.toggle.frame = NSMakeRect(width - 47, 12, 37, 21);
    y += 45;
  }
  self.empty.hidden = y > 55;
  if (!self.empty.hidden) {
    self.empty.frame = NSMakeRect(10, y + 10, width - 20, 20);
    y += 40;
  }
  self.add.frame = NSMakeRect(8, y + 6, 85, 28);
  self.group.frame = NSMakeRect(0, 36, width, y + 42);
  [self setFrameSize:NSMakeSize(width, NSMaxY(self.group.frame))];
  if (self.resized) self.resized(self.frame.size.height);
}
@end

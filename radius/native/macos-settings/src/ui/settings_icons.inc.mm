// Radius Miniatures: original artwork from the approved icon prototype.
// Embedded pixels preserve SVG materials in the native addon and standalone
// settings stub. Keep artwork untinted by table selection or vibrancy.
#import "settings_icon_assets.generated.inc.mm"

static NSString* RadiusSettingsMiniatureId(NSString* paneId, NSString* symbol) {
  // Row artwork can describe a different object than its containing pane.
  if ([symbol isEqual:@"magnifyingglass"]) return @"search";
  if ([symbol isEqual:@"desktopcomputer"]) return @"window";
  if ([symbol isEqual:@"bookmark"] || [symbol isEqual:@"bookmark.fill"]) return @"bookmark";
  if ([symbol isEqual:@"sparkles"]) return @"agent";
  if ([symbol isEqual:@"rectangle.on.rectangle"]) return @"tab";
  if ([symbol isEqual:@"key"] || [symbol isEqual:@"key.fill"]) return @"key";
  if ([symbol isEqual:@"creditcard"] || [symbol isEqual:@"creditcard.fill"]) return @"card";
  NSDictionary* aliases = @{@"chat":@"agent", @"tabs":@"startup", @"developers":@"advanced", @"passwords":@"key", @"autofill":@"card"};
  NSString* iconId = aliases[paneId] ?: paneId;
  NSString* key = [NSString stringWithFormat:@"%@-24-light", iconId];
  return RadiusSettingsMiniatureAssets()[key] ? iconId : nil;
}

static NSImage* RadiusSettingsMiniature(NSString* paneId, NSString* symbol, BOOL dark, CGFloat size) {
  NSString* iconId = RadiusSettingsMiniatureId(paneId, symbol);
  if (!iconId) return nil;
  NSInteger points = size <= 28 ? 24 : 56;
  NSString* key = [NSString stringWithFormat:@"%@-%ld-%@",iconId,(long)points,dark ? @"dark" : @"light"];
  static NSCache<NSString*, NSImage*>* images;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ images = [[NSCache alloc] init]; images.countLimit = 128; });
  NSImage* image = [images objectForKey:key];
  if (!image) {
    NSData* data = [[NSData alloc] initWithBase64EncodedString:RadiusSettingsMiniatureAssets()[key] options:0];
    image = [[NSImage alloc] initWithData:data];
    if (!image) return nil;
    image.size = NSMakeSize(points, points); [image setTemplate:NO];
    [images setObject:image forKey:key];
  }
  return image;
}

// Preserve the high-contrast system-symbol rendering for accessibility and
// unknown extension-provided roles.
static NSColor* RadiusSettingsIconInk(NSString* paneId, BOOL dark, BOOL increasedContrast) {
  NSDictionary<NSString*, NSArray<NSNumber*>*>* colors = @{
    @"account" : @[ @0x17688B, @0x77BBDF ],
    @"tabs" : @[ @0x7547A3, @0xC3A4ED ],
    @"privacy" : @[ @0x3B731D, @0xA4D270 ],
    @"spaces" : @[ @0x7547A3, @0xC3A4ED ],
    @"profiles" : @[ @0xAD490F, @0xF5B274 ],
    @"chat" : @[ @0xAD2F68, @0xEEA0C4 ],
    @"shortcuts" : @[ @0x58626C, @0xC3C8D1 ],
    @"advanced" : @[ @0x58626C, @0xC3C8D1 ],
    @"about" : @[ @0x17688B, @0x77BBDF ],
  };
  NSArray<NSNumber*>* pair = colors[paneId] ?: @[ @0x58626C, @0xC3C8D1 ];
  NSColor* color = HexColor(pair[dark ? 1 : 0].unsignedIntValue);
  return increasedContrast
           ? [color blendedColorWithFraction:0.3 ofColor:dark ? NSColor.whiteColor : NSColor.blackColor]
           : color;
}

static void RadiusDrawSettingsIcon(NSRect bounds, NSImage* glyph, BOOL dark, BOOL increasedContrast, CGFloat scale) {
  CGFloat pixel = 1.0 / MAX(1.0, scale);
  CGFloat unit = MIN(bounds.size.width, bounds.size.height) / 24.0;
  NSRect plate = NSInsetRect(bounds, pixel / 2.0, pixel / 2.0);
  NSBezierPath* shape = [NSBezierPath bezierPathWithRoundedRect:plate xRadius:5.0 * unit yRadius:5.0 * unit];
  NSColor* bottom = HexColor(dark ? 0x30323A : 0xE9EBEE);
  NSColor* top = HexColor(dark ? 0x41444D : 0xFAFBFC);
  if (increasedContrast) {
    [bottom setFill];
    [shape fill];
  } else {
    [[[NSGradient alloc] initWithStartingColor:bottom endingColor:top] drawInBezierPath:shape angle:90];
  }
  [[(dark ? NSColor.whiteColor : NSColor.blackColor) colorWithAlphaComponent:increasedContrast ? 0.42 : 0.12] setStroke];
  shape.lineWidth = pixel;
  [shape stroke];

  if (!increasedContrast) {
    NSBezierPath* edge = [NSBezierPath bezierPath];
    [edge moveToPoint:NSMakePoint(NSMinX(bounds) + 5.5 * unit, NSMaxY(bounds) - pixel)];
    [edge lineToPoint:NSMakePoint(NSMaxX(bounds) - 5.5 * unit, NSMaxY(bounds) - pixel)];
    edge.lineWidth = pixel;
    [[NSColor.whiteColor colorWithAlphaComponent:dark ? 0.22 : 0.8] setStroke];
    [edge stroke];
  }

  // Match the file picker's 16pt ink in a 24pt tile, preserving aspect ratio.
  NSSize size = glyph.size;
  CGFloat fit = 16.0 * unit / MAX(1.0, MAX(size.width, size.height));
  NSRect ink = NSMakeRect(NSMidX(bounds) - size.width * fit / 2.0,
    NSMidY(bounds) - size.height * fit / 2.0, size.width * fit, size.height * fit);
  [NSGraphicsContext saveGraphicsState];
  if (!increasedContrast) {
    NSShadow* relief = [[NSShadow alloc] init];
    relief.shadowOffset = NSMakeSize(0, -0.5 * unit);
    relief.shadowBlurRadius = 0.5 * unit;
    relief.shadowColor = [NSColor.blackColor colorWithAlphaComponent:dark ? 0.25 : 0.12];
    [relief set];
  }
  [glyph drawInRect:ink fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1 respectFlipped:YES hints:nil];
  [NSGraphicsContext restoreGraphicsState];
}

@interface RadiusSettingsIconView : NSView
@property(nonatomic, copy) NSString* paneId;
@property(nonatomic, copy) NSString* symbolName;
@property(nonatomic, copy) NSString* agentLogoId;
@property(nonatomic, strong) NSImage* glyph;
@property(nonatomic) BOOL glyphDark;
@property(nonatomic) BOOL glyphHighContrast;
- (instancetype)initWithFrame:(NSRect)frame paneId:(NSString*)paneId symbol:(NSString*)symbol;
@end

@implementation RadiusSettingsIconView
- (instancetype)initWithFrame:(NSRect)frame paneId:(NSString*)paneId symbol:(NSString*)symbol {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  self.paneId = paneId;
  self.symbolName = symbol;
  self.accessibilityElement = NO;
  return self;
}
- (NSView*)hitTest:(NSPoint)point {
  return nil;
}
- (BOOL)allowsVibrancy {
  return NO;
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  self.needsDisplay = YES;
}
- (void)setAgentLogoId:(NSString*)agentLogoId {
  _agentLogoId = [agentLogoId copy]; self.needsDisplay = YES;
}
- (void)drawRect:(NSRect)dirtyRect {
  BOOL dark = SettingsViewUsesDarkAppearance(self);
  BOOL highContrast = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast;
  if (self.agentLogoId.length) {
    CGFloat side = MIN(self.bounds.size.width,self.bounds.size.height);
    CGFloat pixel = 1.0 / MAX(1.0,self.window.backingScaleFactor ?: 2.0);
    NSRect tile = NSInsetRect(self.bounds,pixel/2,pixel/2);
    NSBezierPath* shape = [NSBezierPath bezierPathWithRoundedRect:tile xRadius:side*0.23 yRadius:side*0.23];
    [NSGraphicsContext saveGraphicsState];
    [shape addClip];
    BOOL claude = [self.agentLogoId isEqual:@"claude-code"] || [self.agentLogoId isEqual:@"claude"];
    [(claude ? HexColor(0xFAF6F0) : NSColor.whiteColor) setFill]; [shape fill];
    NSImage* logo = AgentLogoImage(self.agentLogoId);
    NSRect mark = NSInsetRect(self.bounds,side*0.15,side*0.15);
    [logo drawInRect:mark fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1 respectFlipped:YES hints:@{NSImageHintInterpolation:@(NSImageInterpolationHigh)}];
    [NSGraphicsContext restoreGraphicsState];
    [[NSColor.labelColor colorWithAlphaComponent:highContrast ? 0.6 : dark ? 0.22 : 0.12] setStroke];
    shape.lineWidth = pixel; [shape stroke];
    return;
  }
  NSImage* miniature = highContrast ? nil : RadiusSettingsMiniature(self.paneId, self.symbolName, dark, MIN(self.bounds.size.width,self.bounds.size.height));
  if (miniature) {
    [miniature drawInRect:self.bounds fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1 respectFlipped:YES hints:@{NSImageHintInterpolation:@(NSImageInterpolationHigh)}];
    return;
  }
  if (!self.glyph || dark != self.glyphDark || highContrast != self.glyphHighContrast) {
    NSImage* source = [NSImage imageWithSystemSymbolName:self.symbolName accessibilityDescription:nil]
                        ?: [NSImage imageWithSystemSymbolName:@"gearshape" accessibilityDescription:nil];
    NSImageSymbolConfiguration* config = [[NSImageSymbolConfiguration configurationWithPointSize:16 weight:NSFontWeightRegular]
      configurationByApplyingConfiguration:[NSImageSymbolConfiguration configurationWithPaletteColors:@[ RadiusSettingsIconInk(self.paneId, dark, highContrast) ]]];
    self.glyph = [source imageWithSymbolConfiguration:config];
    [self.glyph setTemplate:NO];
    self.glyphDark = dark;
    self.glyphHighContrast = highContrast;
  }
  RadiusDrawSettingsIcon(self.bounds, self.glyph, dark, highContrast, self.window.backingScaleFactor ?: 2.0);
}
@end

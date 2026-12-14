#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <QuartzCore/QuartzCore.h>

#include <node_api.h>
#include <cstring>
#include <string>

// =============================================================================
// Native Cmd+Tab/Ctrl+Tab style switcher panel for browser-shell.
//
// The renderer asks the main process to show this overlay while the user holds
// the modifier key. The panel renders over the embedded contentview because it
// is a separate borderless NSPanel positioned over the source window.
// =============================================================================

namespace {

constexpr CGFloat kCardCornerRadius = 22.0;
constexpr CGFloat kCardHorizontalPadding = 12.0;
constexpr CGFloat kCardVerticalPadding = 16.0;
constexpr CGFloat kItemHorizontalSpacing = 12.0;
constexpr CGFloat kThumbnailWidth = 168.0;
constexpr CGFloat kThumbnailHeight = 105.0;
constexpr CGFloat kLabelTopGap = 8.0;
constexpr CGFloat kLabelHeight = 16.0;
constexpr CGFloat kGroupLabelTopGap = 1.0;
constexpr CGFloat kGroupLabelHeight = 14.0;
constexpr CGFloat kCardMaxWidthRatio = 0.94;

NSString* const kBoundsKey = @"bounds";
NSString* const kTabsKey = @"tabs";
NSString* const kSelectedIndexKey = @"selectedIndex";

NSRect ScreenRectToCocoaRect(NSDictionary* dict) {
  const CGFloat x = [dict[@"x"] doubleValue];
  const CGFloat y = [dict[@"y"] doubleValue];
  const CGFloat width = [dict[@"width"] doubleValue];
  const CGFloat height = [dict[@"height"] doubleValue];
  // Electron's desktop DIP origin is the primary display's top-left. AppKit's
  // origin is that same display's bottom-left, even when another display is
  // taller or sits above it. The desktop union (or mainScreen, which follows
  // keyboard focus) is not the coordinate-system anchor. Keep values in points.
  const NSRect primaryFrame = NSScreen.screens.firstObject.frame;
  return NSMakeRect(x, NSMaxY(primaryFrame) - y - height, width, height);
}

NSDictionary* ParseJsonPayload(NSString* json) {
  if (json.length == 0) {
    return nil;
  }
  NSData* data = [json dataUsingEncoding:NSUTF8StringEncoding];
  if (!data) {
    return nil;
  }
  id object = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  return [object isKindOfClass:[NSDictionary class]] ? (NSDictionary*)object : nil;
}

NSImage* ImageFromDataUri(NSString* dataUri) {
  if (![dataUri isKindOfClass:[NSString class]] || dataUri.length == 0) {
    return nil;
  }
  NSRange comma = [dataUri rangeOfString:@","];
  if (comma.location == NSNotFound) {
    return nil;
  }
  NSString* metadata = [[dataUri substringToIndex:comma.location] lowercaseString];
  NSString* payload = [dataUri substringFromIndex:NSMaxRange(comma)];
  NSData* data = nil;
  if ([metadata containsString:@";base64"]) {
    data = [[NSData alloc] initWithBase64EncodedString:payload
                                               options:NSDataBase64DecodingIgnoreUnknownCharacters];
  } else {
    NSString* decoded = [payload stringByRemovingPercentEncoding] ?: payload;
    data = [decoded dataUsingEncoding:NSUTF8StringEncoding];
  }
  if (!data) {
    return nil;
  }
  return [[NSImage alloc] initWithData:data];
}

id LayerContentsFromImage(NSImage* image) {
  if (!image) {
    return nil;
  }
  CGImageRef imageRef = [image CGImageForProposedRect:nullptr context:nil hints:nil];
  return imageRef ? (__bridge id)imageRef : nil;
}

BOOL AppearanceUsesDarkMode(NSAppearance* appearance) {
  NSAppearance* effectiveAppearance = appearance ?: NSApp.effectiveAppearance;
  NSString* bestMatch = [effectiveAppearance bestMatchFromAppearancesWithNames:@[
    NSAppearanceNameAqua,
    NSAppearanceNameDarkAqua,
  ]];
  return [bestMatch isEqualToString:NSAppearanceNameDarkAqua];
}

NSColor* LabelTextColor(BOOL usesDarkAppearance, BOOL selected) {
  if (usesDarkAppearance) {
    return [NSColor colorWithWhite:1.0 alpha:selected ? 1.0 : 0.92];
  }
  return [NSColor colorWithWhite:0.0 alpha:0.92];
}

NSColor* GroupLabelTextColor(BOOL usesDarkAppearance, BOOL selected) {
  if (usesDarkAppearance) {
    return [NSColor colorWithWhite:1.0 alpha:selected ? 0.78 : 0.58];
  }
  return [NSColor colorWithWhite:0.0 alpha:selected ? 0.72 : 0.54];
}

CGRect AspectFillRect(NSSize imageSize, CGRect bounds) {
  if (imageSize.width <= 0 || imageSize.height <= 0 ||
      bounds.size.width <= 0 || bounds.size.height <= 0) {
    return bounds;
  }
  const CGFloat scale = MAX(bounds.size.width / imageSize.width,
                            bounds.size.height / imageSize.height);
  const CGFloat width = imageSize.width * scale;
  const CGFloat height = imageSize.height * scale;
  return CGRectMake(bounds.origin.x + (bounds.size.width - width) * 0.5,
                    bounds.origin.y + (bounds.size.height - height) * 0.5,
                    width,
                    height);
}

NSArray<NSNumber*>* NormalizedPreviewSizes(id rawSizes, NSUInteger count) {
  NSMutableArray<NSNumber*>* sizes = [NSMutableArray arrayWithCapacity:count];
  double total = 0.0;
  if ([rawSizes isKindOfClass:[NSArray class]]) {
    NSArray* array = (NSArray*)rawSizes;
    for (NSUInteger i = 0; i < count; i++) {
      double value = i < array.count && [array[i] respondsToSelector:@selector(doubleValue)]
          ? [array[i] doubleValue]
          : 0.0;
      if (value <= 0.0) {
        value = 0.0;
      }
      [sizes addObject:@(value)];
      total += value;
    }
  }
  if (sizes.count != count || total <= 0.0) {
    [sizes removeAllObjects];
    for (NSUInteger i = 0; i < count; i++) {
      [sizes addObject:@(1.0)];
    }
    total = (double)count;
  }
  for (NSUInteger i = 0; i < count; i++) {
    sizes[i] = @([sizes[i] doubleValue] / total);
  }
  return sizes;
}

void AddPreviewImageLayer(CALayer* parent, NSString* dataUri, CGRect frame) {
  CALayer* container = [CALayer layer];
  container.frame = frame;
  container.masksToBounds = YES;
  container.backgroundColor = [NSColor colorWithWhite:0.08 alpha:1.0].CGColor;
  [parent addSublayer:container];

  NSImage* image = ImageFromDataUri(dataUri);
  id contents = LayerContentsFromImage(image);
  if (!contents) {
    return;
  }

  CALayer* imageLayer = [CALayer layer];
  imageLayer.contents = contents;
  imageLayer.contentsGravity = kCAGravityResizeAspectFill;
  imageLayer.frame = AspectFillRect(image.size, container.bounds);
  imageLayer.masksToBounds = YES;
  [container addSublayer:imageLayer];
}

void AddPreviewLayoutLayers(CALayer* parent,
                            NSDictionary* node,
                            CGRect frame) {
  if (![node isKindOfClass:[NSDictionary class]]) {
    return;
  }
  NSString* kind = [node[@"kind"] isKindOfClass:[NSString class]]
      ? node[@"kind"]
      : nil;
  if ([kind isEqualToString:@"leaf"]) {
    NSString* preview = [node[@"preview"] isKindOfClass:[NSString class]]
        ? node[@"preview"]
        : nil;
    AddPreviewImageLayer(parent, preview, frame);
    return;
  }

  if (![kind isEqualToString:@"split"]) {
    return;
  }

  NSArray* children = [node[@"children"] isKindOfClass:[NSArray class]]
      ? node[@"children"]
      : nil;
  if (children.count == 0) {
    return;
  }

  NSString* axis = [node[@"axis"] isKindOfClass:[NSString class]]
      ? node[@"axis"]
      : @"horizontal";
  NSArray<NSNumber*>* sizes = NormalizedPreviewSizes(node[@"sizes"], children.count);
  const CGFloat gap = 1.0;
  const BOOL horizontal = ![axis isEqualToString:@"vertical"];
  const CGFloat available = horizontal
      ? frame.size.width - gap * (children.count - 1)
      : frame.size.height - gap * (children.count - 1);
  CGFloat cursor = horizontal ? frame.origin.x : frame.origin.y;

  for (NSUInteger i = 0; i < children.count; i++) {
    const CGFloat extent = MAX(0.0, available * [sizes[i] doubleValue]);
    CGRect childFrame = horizontal
        ? CGRectMake(cursor, frame.origin.y, extent, frame.size.height)
        : CGRectMake(frame.origin.x, cursor, frame.size.width, extent);
    if ([children[i] isKindOfClass:[NSDictionary class]]) {
      AddPreviewLayoutLayers(parent, children[i], childFrame);
    }
    cursor += extent + gap;
  }
}

bool RunBoolOnMainThread(bool (^block)(void)) {
  if ([NSThread isMainThread]) {
    return block();
  }
  __block bool result = false;
  dispatch_sync(dispatch_get_main_queue(), ^{ result = block(); });
  return result;
}

NSString* GetStringArgument(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) {
    return nil;
  }
  std::string buffer(length + 1, '\0');
  if (napi_get_value_string_utf8(env, value, buffer.data(), buffer.size(), &length) != napi_ok) {
    return nil;
  }
  return [[NSString alloc] initWithUTF8String:buffer.c_str()];
}

NSView* SourceViewFromHandleBuffer(napi_env env, napi_value value) {
  void* data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok ||
      length < sizeof(NSView*)) {
    return nil;
  }
  // CRITICAL: never `memcpy` an Obj-C pointer into a __strong (ARC default)
  // local — ARC will emit a release on scope exit for a reference it never
  // retained, slowly over-releasing the NSView (BridgedContentView in the
  // Electron host window). Each call would silently drop the retain count
  // by 1 until the view dealloc'd while still attached to its superview.
  // Stage through a raw `void*` and use a __bridge cast which does not
  // mutate any retain counts.
  void* raw = nullptr;
  memcpy(&raw, data, sizeof(raw));
  if (raw == nullptr) {
    return nil;
  }
  return (__bridge NSView*)raw;
}

napi_value CreateBoolean(napi_env env, bool value) {
  napi_value result = nullptr;
  napi_get_boolean(env, value, &result);
  return result;
}

}  // namespace

// =============================================================================
// Tab card view
// =============================================================================

@interface BSTabSwitcherCard : NSView
@property(nonatomic, assign) BOOL selected;
- (instancetype)initWithTab:(NSDictionary*)tab;
- (instancetype)initWithTab:(NSDictionary*)tab
         usesDarkAppearance:(BOOL)usesDarkAppearance;
- (void)setSelected:(BOOL)selected animated:(BOOL)animated;
- (void)refreshTextBacking;
@end

@implementation BSTabSwitcherCard {
  CALayer* _selectionBackgroundLayer;
  CALayer* _thumbnailLayer;
  CALayer* _previewImageLayer;
  CATextLayer* _titleLayer;
  CATextLayer* _groupNameLayer;
  CALayer* _faviconLayer;
  NSMutableArray<CALayer*>* _labelItemLayers;
  NSMutableArray<CATextLayer*>* _labelTextLayers;
  BOOL _usesDarkAppearance;
}

- (BOOL)isFlipped { return YES; }

- (void)refreshTextBacking {
  // The switcher can live on a different display from NSScreen.mainScreen.
  // Re-rasterize all text on attachment and every backing-scale transition.
  const CGFloat scale = self.window ? self.window.backingScaleFactor : 1.0;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  _titleLayer.contentsScale = scale;
  _groupNameLayer.contentsScale = scale;
  [_titleLayer setNeedsDisplay];
  [_groupNameLayer setNeedsDisplay];
  for (CATextLayer* textLayer in _labelTextLayers) {
    textLayer.contentsScale = scale;
    [textLayer setNeedsDisplay];
  }
  [CATransaction commit];
}

- (void)viewDidMoveToWindow {
  [super viewDidMoveToWindow];
  [self refreshTextBacking];
}

- (void)viewDidChangeBackingProperties {
  [super viewDidChangeBackingProperties];
  [self refreshTextBacking];
}

- (instancetype)initWithTab:(NSDictionary*)tab {
  return [self initWithTab:tab usesDarkAppearance:YES];
}

- (instancetype)initWithTab:(NSDictionary*)tab
         usesDarkAppearance:(BOOL)usesDarkAppearance {
  // The card view extends past the thumbnail in every direction so the
  // selection background can wrap around the entire card (thumbnail + label)
  // with breathing room.
  const CGFloat selectionInset = 8.0;
  const CGFloat cardWidth = kThumbnailWidth + selectionInset * 2.0;
  const CGFloat cardHeight =
      kThumbnailHeight + kLabelTopGap + kLabelHeight +
      kGroupLabelTopGap + kGroupLabelHeight + selectionInset * 2.0;
  self = [super initWithFrame:NSMakeRect(0, 0, cardWidth, cardHeight)];
  if (!self) {
    return nil;
  }

  _usesDarkAppearance = usesDarkAppearance;

  self.wantsLayer = YES;
  self.layer = [CALayer layer];
  self.layer.geometryFlipped = YES;
  self.layer.masksToBounds = NO;
  self.layer.backgroundColor = NSColor.clearColor.CGColor;

  // Selection background: wraps the entire card (thumbnail + label area).
  _selectionBackgroundLayer = [CALayer layer];
  _selectionBackgroundLayer.frame = CGRectMake(0, 0, cardWidth, cardHeight);
  _selectionBackgroundLayer.cornerRadius = 14.0;
  _selectionBackgroundLayer.cornerCurve = kCACornerCurveContinuous;
  _selectionBackgroundLayer.backgroundColor =
      [NSColor colorWithRed:0.16 green:0.46 blue:0.96 alpha:1.0].CGColor;
  _selectionBackgroundLayer.opacity = 0.0;
  [self.layer addSublayer:_selectionBackgroundLayer];

  const CGFloat thumbnailCornerRadius = 9.0;
  _thumbnailLayer = [CALayer layer];
  _thumbnailLayer.frame = CGRectMake(selectionInset,
                                     selectionInset,
                                     kThumbnailWidth,
                                     kThumbnailHeight);
  _thumbnailLayer.cornerRadius = thumbnailCornerRadius;
  _thumbnailLayer.cornerCurve = kCACornerCurveContinuous;
  _thumbnailLayer.masksToBounds = YES;
  _thumbnailLayer.backgroundColor =
      [NSColor colorWithWhite:0.08 alpha:1.0].CGColor;
  [self.layer addSublayer:_thumbnailLayer];

  _previewImageLayer = [CALayer layer];
  _previewImageLayer.masksToBounds = YES;
  _previewImageLayer.contentsGravity = kCAGravityResizeAspectFill;
  _previewImageLayer.backgroundColor = NSColor.clearColor.CGColor;
  [_thumbnailLayer addSublayer:_previewImageLayer];

  const CGFloat faviconSize = 14.0;
  const CGFloat labelY =
      selectionInset + kThumbnailHeight + kLabelTopGap;
  _faviconLayer = [CALayer layer];
  _faviconLayer.frame = CGRectMake(selectionInset,
                                   labelY + (kLabelHeight - faviconSize) * 0.5,
                                   faviconSize,
                                   faviconSize);
  _faviconLayer.cornerRadius = 3.0;
  _faviconLayer.masksToBounds = YES;
  _faviconLayer.contentsGravity = kCAGravityResizeAspect;
  _faviconLayer.backgroundColor =
      [NSColor colorWithWhite:1.0 alpha:0.18].CGColor;
  [self.layer addSublayer:_faviconLayer];

  const CGFloat titleX = selectionInset + faviconSize + 6.0;
  _titleLayer = [CATextLayer layer];
  _titleLayer.frame = CGRectMake(titleX,
                                 labelY,
                                 cardWidth - titleX - selectionInset,
                                 kLabelHeight);
  _titleLayer.foregroundColor = LabelTextColor(_usesDarkAppearance, NO).CGColor;
  NSFont* titleFont =
      [NSFont systemFontOfSize:12.5 weight:NSFontWeightSemibold];
  _titleLayer.font = (__bridge CFTypeRef)titleFont;
  _titleLayer.fontSize = titleFont.pointSize;
  _titleLayer.truncationMode = kCATruncationEnd;
  _titleLayer.alignmentMode = kCAAlignmentLeft;
  _titleLayer.contentsScale = self.window ? self.window.backingScaleFactor : 1.0;
  [self.layer addSublayer:_titleLayer];

  const CGFloat groupNameY = labelY + kLabelHeight + kGroupLabelTopGap;
  _groupNameLayer = [CATextLayer layer];
  _groupNameLayer.frame = CGRectMake(titleX,
                                     groupNameY,
                                     cardWidth - titleX - selectionInset,
                                     kGroupLabelHeight);
  _groupNameLayer.foregroundColor =
      GroupLabelTextColor(_usesDarkAppearance, NO).CGColor;
  NSFont* groupNameFont =
      [NSFont systemFontOfSize:11.0 weight:NSFontWeightMedium];
  _groupNameLayer.font = (__bridge CFTypeRef)groupNameFont;
  _groupNameLayer.fontSize = groupNameFont.pointSize;
  _groupNameLayer.truncationMode = kCATruncationEnd;
  _groupNameLayer.alignmentMode = kCAAlignmentLeft;
  _groupNameLayer.contentsScale = self.window ? self.window.backingScaleFactor : 1.0;
  _groupNameLayer.hidden = YES;
  [self.layer addSublayer:_groupNameLayer];

  _labelItemLayers = [NSMutableArray array];
  _labelTextLayers = [NSMutableArray array];

  [self applyTab:tab];
  return self;
}

- (void)clearSplitLabelLayers {
  for (CALayer* layer in _labelItemLayers) {
    [layer removeFromSuperlayer];
  }
  [_labelItemLayers removeAllObjects];
  [_labelTextLayers removeAllObjects];
}

- (void)applyLabelTextColor {
  CGColorRef color = LabelTextColor(_usesDarkAppearance, _selected).CGColor;
  _titleLayer.foregroundColor = color;
  _groupNameLayer.foregroundColor =
      GroupLabelTextColor(_usesDarkAppearance, _selected).CGColor;
  for (CATextLayer* layer in _labelTextLayers) {
    layer.foregroundColor = color;
  }
}

- (BOOL)applySplitLabelItems:(NSArray*)items
                  selectionInset:(CGFloat)selectionInset
                     faviconSize:(CGFloat)faviconSize
                          labelY:(CGFloat)labelY
                      labelHeight:(CGFloat)labelHeight
                        cardWidth:(CGFloat)cardWidth {
  if (![items isKindOfClass:[NSArray class]] || items.count <= 1) {
    return NO;
  }

  [self clearSplitLabelLayers];
  _faviconLayer.hidden = YES;
  _titleLayer.hidden = YES;

  const CGFloat gap = 3.0;
  CGFloat cursorX = selectionInset;
  const CGFloat maxX = cardWidth - selectionInset;
  const CGFloat availableWidth = maxX - selectionInset;
  const CGFloat textWidthBudget =
      MAX(34.0, (availableWidth - items.count * (faviconSize + gap) -
                 (items.count - 1) * gap) /
                    items.count);
  NSFont* titleFont =
      [NSFont systemFontOfSize:12.5 weight:NSFontWeightSemibold];

  for (NSUInteger i = 0; i < items.count; i++) {
    NSDictionary* item = [items[i] isKindOfClass:[NSDictionary class]]
        ? items[i]
        : nil;
    if (!item) {
      continue;
    }
    if (cursorX >= maxX) {
      break;
    }

    NSImage* favicon = ImageFromDataUri(item[@"favicon"]);
    CALayer* faviconLayer = [CALayer layer];
    faviconLayer.frame = CGRectMake(cursorX,
                                    labelY + (labelHeight - faviconSize) * 0.5,
                                    faviconSize,
                                    faviconSize);
    faviconLayer.cornerRadius = 3.0;
    faviconLayer.masksToBounds = YES;
    faviconLayer.contentsGravity = kCAGravityResizeAspect;
    id faviconContents = LayerContentsFromImage(favicon);
    if (faviconContents) {
      faviconLayer.contents = faviconContents;
      faviconLayer.backgroundColor = NSColor.clearColor.CGColor;
    } else {
      faviconLayer.backgroundColor =
          [NSColor colorWithWhite:1.0 alpha:0.18].CGColor;
    }
    [self.layer addSublayer:faviconLayer];
    [_labelItemLayers addObject:faviconLayer];
    cursorX += faviconSize + gap;

    NSString* title = [item[@"title"] isKindOfClass:[NSString class]]
        ? item[@"title"]
        : @"New Tab";
    if (title.length == 0) {
      title = @"New Tab";
    }
    const CGFloat textWidth =
        MAX(0.0, MIN(textWidthBudget, maxX - cursorX));
    if (textWidth <= 0.0) {
      break;
    }
    CATextLayer* textLayer = [CATextLayer layer];
    textLayer.frame = CGRectMake(cursorX, labelY, textWidth, labelHeight);
    textLayer.string = title;
    textLayer.font = (__bridge CFTypeRef)titleFont;
    textLayer.fontSize = titleFont.pointSize;
    textLayer.truncationMode = kCATruncationEnd;
    textLayer.alignmentMode = kCAAlignmentLeft;
    textLayer.contentsScale = self.window ? self.window.backingScaleFactor : 1.0;
    [self.layer addSublayer:textLayer];
    [_labelItemLayers addObject:textLayer];
    [_labelTextLayers addObject:textLayer];
    cursorX += textWidth + gap;
  }

  [self applyLabelTextColor];
  return YES;
}

- (void)applyTab:(NSDictionary*)tab {
  NSString* title = [tab[@"title"] isKindOfClass:[NSString class]]
      ? tab[@"title"]
      : @"New Tab";
  if (title.length == 0) {
    title = @"New Tab";
  }
  _titleLayer.string = title;
  NSString* groupName = [tab[@"groupName"] isKindOfClass:[NSString class]]
      ? tab[@"groupName"]
      : nil;
  groupName = [groupName stringByTrimmingCharactersInSet:
      [NSCharacterSet whitespaceAndNewlineCharacterSet]];
  _groupNameLayer.string = groupName ?: @"";
  _groupNameLayer.hidden = groupName.length == 0;
  [self clearSplitLabelLayers];
  _faviconLayer.hidden = NO;
  _titleLayer.hidden = NO;

  const CGFloat selectionInset = 8.0;
  const CGFloat faviconSize = 14.0;
  const CGFloat labelY =
      selectionInset + kThumbnailHeight + kLabelTopGap;
  const CGFloat groupNameY = labelY + kLabelHeight + kGroupLabelTopGap;
  const CGFloat titleX = selectionInset + faviconSize + 6.0;
  _groupNameLayer.frame = CGRectMake(titleX,
                                     groupNameY,
                                     NSWidth(self.frame) - titleX - selectionInset,
                                     kGroupLabelHeight);

  NSImage* favicon = ImageFromDataUri(tab[@"favicon"]);
  if (!favicon) {
    // `thumbnail` mirrors Chromium's DesktopMediaList::Source.thumbnail: the
    // small image associated with a source. Keep `favicon` for compatibility
    // with existing renderer payloads, but allow the Chromium-shaped field too.
    favicon = ImageFromDataUri(tab[@"thumbnail"]);
  }
  id faviconContents = LayerContentsFromImage(favicon);
  if (faviconContents) {
    _faviconLayer.contents = faviconContents;
    _faviconLayer.backgroundColor = NSColor.clearColor.CGColor;
  } else {
    _faviconLayer.contents = nil;
    _faviconLayer.backgroundColor =
        [NSColor colorWithWhite:1.0 alpha:0.18].CGColor;
  }

  NSArray* labelItems = [tab[@"labelItems"] isKindOfClass:[NSArray class]]
      ? tab[@"labelItems"]
      : nil;
  if ([self applySplitLabelItems:labelItems
                  selectionInset:selectionInset
                     faviconSize:faviconSize
                          labelY:labelY
                      labelHeight:kLabelHeight
                        cardWidth:NSWidth(self.frame)]) {
    // Split label renderer installed its own favicon/title layers.
    _groupNameLayer.frame = CGRectMake(selectionInset,
                                       groupNameY,
                                       NSWidth(self.frame) - selectionInset * 2.0,
                                       kGroupLabelHeight);
  }

  for (CALayer* layer in [_thumbnailLayer.sublayers copy]) {
    [layer removeFromSuperlayer];
  }

  NSDictionary* previewLayout =
      [tab[@"previewLayout"] isKindOfClass:[NSDictionary class]]
          ? tab[@"previewLayout"]
          : nil;
  if (previewLayout) {
    AddPreviewLayoutLayers(_thumbnailLayer, previewLayout, _thumbnailLayer.bounds);
    return;
  }

  // `preview` mirrors Chromium's DesktopMediaList::Source.preview: the large
  // image shown for the selected source. Do not fall back to `thumbnail` here:
  // in browser-shell that field is the small favicon/source icon.
  NSImage* preview = ImageFromDataUri(tab[@"preview"]);
  id thumbnailContents = LayerContentsFromImage(preview);
  [_thumbnailLayer addSublayer:_previewImageLayer];
  if (thumbnailContents) {
    _previewImageLayer.contents = thumbnailContents;
    _previewImageLayer.frame = AspectFillRect(preview.size, _thumbnailLayer.bounds);
  } else {
    _previewImageLayer.contents = nil;
    _previewImageLayer.frame = _thumbnailLayer.bounds;
  }
}

- (void)setSelected:(BOOL)selected animated:(BOOL)animated {
  if (_selected == selected) {
    return;
  }
  _selected = selected;
  [CATransaction begin];
  [CATransaction setDisableActions:!animated];
  [CATransaction setAnimationDuration:animated ? 0.12 : 0.0];
  _selectionBackgroundLayer.opacity = selected ? 1.0 : 0.0;
  [self applyLabelTextColor];
  [CATransaction commit];
}

@end

// =============================================================================
// Switcher panel content view
// =============================================================================

@interface BSTabSwitcherContentView : NSView
- (instancetype)initWithPayload:(NSDictionary*)payload
                  containerSize:(NSSize)containerSize;
- (instancetype)initWithPayload:(NSDictionary*)payload
                  containerSize:(NSSize)containerSize
             usesDarkAppearance:(BOOL)usesDarkAppearance;
- (void)applySelectedIndex:(NSInteger)index animated:(BOOL)animated;
- (void)applyPayload:(NSDictionary*)payload
       containerSize:(NSSize)containerSize;
- (void)applyPayload:(NSDictionary*)payload
       containerSize:(NSSize)containerSize
  usesDarkAppearance:(BOOL)usesDarkAppearance;
@end

@implementation BSTabSwitcherContentView {
  CALayer* _backdropLayer;
  CALayer* _cardLayer;
  NSVisualEffectView* _cardBlurView;
  NSMutableArray<BSTabSwitcherCard*>* _cards;
  NSInteger _selectedIndex;
  BOOL _usesDarkAppearance;
}

- (BOOL)isFlipped { return YES; }

- (instancetype)initWithPayload:(NSDictionary*)payload
                  containerSize:(NSSize)containerSize {
  return [self initWithPayload:payload
                 containerSize:containerSize
            usesDarkAppearance:YES];
}

- (instancetype)initWithPayload:(NSDictionary*)payload
                  containerSize:(NSSize)containerSize
             usesDarkAppearance:(BOOL)usesDarkAppearance {
  self = [super initWithFrame:NSMakeRect(0, 0, containerSize.width, containerSize.height)];
  if (!self) {
    return nil;
  }

  _usesDarkAppearance = usesDarkAppearance;

  self.wantsLayer = YES;
  self.layer = [CALayer layer];
  self.layer.geometryFlipped = YES;
  self.layer.masksToBounds = NO;
  self.layer.backgroundColor = NSColor.clearColor.CGColor;

  _backdropLayer = [CALayer layer];
  _backdropLayer.backgroundColor =
      [NSColor colorWithWhite:0.0 alpha:0.001].CGColor;
  _backdropLayer.frame = self.bounds;
  [self.layer addSublayer:_backdropLayer];

  // Frosted glass card backdrop. NSVisualEffectView delivers the blur Apple
  // uses on Cmd+Tab; we tint it dark with an overlay layer so it reads as a
  // dark popover regardless of the desktop wallpaper.
  _cardBlurView = [[NSVisualEffectView alloc] initWithFrame:NSZeroRect];
  _cardBlurView.material = NSVisualEffectMaterialHUDWindow;
  _cardBlurView.blendingMode = NSVisualEffectBlendingModeBehindWindow;
  _cardBlurView.state = NSVisualEffectStateActive;
  _cardBlurView.wantsLayer = YES;
  _cardBlurView.layer.cornerRadius = kCardCornerRadius;
  _cardBlurView.layer.cornerCurve = kCACornerCurveContinuous;
  _cardBlurView.layer.masksToBounds = YES;
  // Inner stroke right at the clipped edge — masks any sub-pixel fringe
  // visible at the rounded corners against the desktop behind the panel.
  _cardBlurView.layer.borderColor =
      [NSColor colorWithWhite:1.0 alpha:0.32].CGColor;
  _cardBlurView.layer.borderWidth = 1.0;
  [self addSubview:_cardBlurView];

  _cardLayer = [CALayer layer];
  _cardLayer.cornerRadius = kCardCornerRadius;
  _cardLayer.cornerCurve = kCACornerCurveContinuous;
  _cardLayer.masksToBounds = NO;
  _cardLayer.backgroundColor =
      [NSColor colorWithRed:0.07 green:0.08 blue:0.10 alpha:0.45].CGColor;
  // 1pt hairline border — aliasing along the rounded corner reads as a faint
  // dark fringe; a soft white inner stroke at the same radius blends it out.
  _cardLayer.borderColor =
      [NSColor colorWithWhite:1.0 alpha:0.30].CGColor;
  _cardLayer.borderWidth = 1.0;
  _cardLayer.shadowColor = NSColor.blackColor.CGColor;
  _cardLayer.shadowOpacity = 0.22;
  _cardLayer.shadowOffset = CGSizeMake(0, 8);
  _cardLayer.shadowRadius = 14.0;
  [self.layer addSublayer:_cardLayer];

  _cards = [NSMutableArray array];
  _selectedIndex = -1;

  [self applyPayload:payload
       containerSize:containerSize
  usesDarkAppearance:usesDarkAppearance];
  return self;
}

- (void)layoutCardsForTabs:(NSArray<NSDictionary*>*)tabs
              containerSize:(NSSize)containerSize {
  for (BSTabSwitcherCard* card in _cards) {
    [card removeFromSuperview];
  }
  [_cards removeAllObjects];

  if (tabs.count == 0) {
    _cardLayer.frame = CGRectZero;
    _cardBlurView.frame = NSZeroRect;
    return;
  }

  const NSInteger tabCount = (NSInteger)tabs.count;

  // Probe one card to discover its real outer footprint (it includes a small
  // inset around the thumbnail so the selection background can wrap it).
  BSTabSwitcherCard* probe = [[BSTabSwitcherCard alloc] initWithTab:@{}
                                                usesDarkAppearance:_usesDarkAppearance];
  const CGFloat cardOuterWidth = NSWidth(probe.frame);
  const CGFloat cardOuterHeight = NSHeight(probe.frame);

  const CGFloat naturalWidth = tabCount * cardOuterWidth +
                               (tabCount - 1) * kItemHorizontalSpacing;
  const CGFloat availableWidth = MAX(1.0, containerSize.width * kCardMaxWidthRatio -
                                            2.0 * kCardHorizontalPadding);
  const CGFloat scale = MIN(1.0, availableWidth / naturalWidth);
  const CGFloat panelWidth = naturalWidth * scale + 2.0 * kCardHorizontalPadding;
  const CGFloat panelHeight = cardOuterHeight * scale + 2.0 * kCardVerticalPadding;

  const CGFloat panelOriginX =
      floor((containerSize.width - panelWidth) * 0.5);
  const CGFloat panelOriginY =
      floor((containerSize.height - panelHeight) * 0.5);

  _cardLayer.frame =
      CGRectMake(panelOriginX, panelOriginY, panelWidth, panelHeight);
  CGPathRef shadowPath = CGPathCreateWithRoundedRect(
      _cardLayer.bounds, kCardCornerRadius, kCardCornerRadius, nil);
  _cardLayer.shadowPath = shadowPath;
  CGPathRelease(shadowPath);
  _cardBlurView.frame =
      NSMakeRect(panelOriginX, panelOriginY, panelWidth, panelHeight);

  const CGFloat originX = panelOriginX + kCardHorizontalPadding;
  const CGFloat originY = panelOriginY + kCardVerticalPadding;
  for (NSInteger i = 0; i < tabCount; i++) {
    BSTabSwitcherCard* card = [[BSTabSwitcherCard alloc] initWithTab:tabs[i]
                                                  usesDarkAppearance:_usesDarkAppearance];
    card.frame = NSMakeRect(originX + i * (cardOuterWidth + kItemHorizontalSpacing) * scale,
      originY, cardOuterWidth * scale, cardOuterHeight * scale);
    card.bounds = NSMakeRect(0, 0, cardOuterWidth, cardOuterHeight);
    [self addSubview:card];
    [_cards addObject:card];
  }
}

- (void)applyPayload:(NSDictionary*)payload
       containerSize:(NSSize)containerSize {
  [self applyPayload:payload
       containerSize:containerSize
  usesDarkAppearance:_usesDarkAppearance];
}

- (void)applyPayload:(NSDictionary*)payload
       containerSize:(NSSize)containerSize
  usesDarkAppearance:(BOOL)usesDarkAppearance {
  _usesDarkAppearance = usesDarkAppearance;
  self.frame = NSMakeRect(0, 0, containerSize.width, containerSize.height);
  _backdropLayer.frame = self.bounds;

  NSArray* rawTabs = payload[kTabsKey];
  NSArray<NSDictionary*>* tabs = [rawTabs isKindOfClass:[NSArray class]]
      ? (NSArray<NSDictionary*>*)rawTabs
      : @[];

  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  [self layoutCardsForTabs:tabs containerSize:containerSize];
  [CATransaction commit];

  NSNumber* selectedIndex = payload[kSelectedIndexKey];
  const NSInteger nextIndex = [selectedIndex isKindOfClass:[NSNumber class]]
      ? [selectedIndex integerValue]
      : 0;
  _selectedIndex = -1;
  [self applySelectedIndex:nextIndex animated:NO];
}

- (void)applySelectedIndex:(NSInteger)index animated:(BOOL)animated {
  if (_cards.count == 0) {
    _selectedIndex = -1;
    return;
  }
  NSInteger clamped = index;
  if (clamped < 0) {
    clamped = 0;
  }
  if (clamped >= (NSInteger)_cards.count) {
    clamped = (NSInteger)_cards.count - 1;
  }

  if (_selectedIndex == clamped) {
    return;
  }
  if (_selectedIndex >= 0 && _selectedIndex < (NSInteger)_cards.count) {
    [_cards[_selectedIndex] setSelected:NO animated:animated];
  }
  _selectedIndex = clamped;
  [_cards[_selectedIndex] setSelected:YES animated:animated];
}

@end

// =============================================================================
// Session bookkeeping
// =============================================================================

@interface BSTabSwitcherSession : NSObject
@property(nonatomic, assign) BOOL cancelled;
@property(nonatomic, assign) BOOL controlReleased;
@property(nonatomic, strong) id globalModifierMonitor;
@property(nonatomic, strong) id localModifierMonitor;
@property(nonatomic, weak) NSWindow* sourceWindow;
@property(nonatomic, strong) NSPanel* panel;
@property(nonatomic, strong) BSTabSwitcherContentView* contentView;
@end

@implementation BSTabSwitcherSession
@end

namespace {

NSMutableDictionary<NSString*, BSTabSwitcherSession*>* SwitcherSessions() {
  static NSMutableDictionary<NSString*, BSTabSwitcherSession*>* sessions;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    sessions = [[NSMutableDictionary alloc] init];
  });
  return sessions;
}

void MarkControlReleaseForSession(NSString* sessionId, NSEvent* event) {
  if (!sessionId || event.type != NSEventTypeFlagsChanged) {
    return;
  }
  BSTabSwitcherSession* session = SwitcherSessions()[sessionId];
  if (!session) {
    return;
  }
  const NSEventModifierFlags flags =
      event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
  if ((flags & NSEventModifierFlagControl) == 0) {
    session.controlReleased = YES;
  }
}

bool MarkEscapeForSession(NSString* sessionId, NSEvent* event) {
  BSTabSwitcherSession* session = sessionId ? SwitcherSessions()[sessionId] : nil;
  if (!session || event.type != NSEventTypeKeyDown || event.keyCode != 53) {
    return false;
  }
  // Embedded ContentsViews do not reliably forward Escape to the shell's
  // before-input-event listener. Observe it at the same native seam as Control.
  session.cancelled = YES;
  return true;
}

void RemoveControlReleaseMonitors(BSTabSwitcherSession* session) {
  if (!session) {
    return;
  }
  if (session.localModifierMonitor) {
    [NSEvent removeMonitor:session.localModifierMonitor];
    session.localModifierMonitor = nil;
  }
  if (session.globalModifierMonitor) {
    [NSEvent removeMonitor:session.globalModifierMonitor];
    session.globalModifierMonitor = nil;
  }
}

void InstallControlReleaseMonitors(NSString* sessionId,
                                   BSTabSwitcherSession* session) {
  if (!sessionId || !session) {
    return;
  }
  RemoveControlReleaseMonitors(session);
  session.controlReleased = NO;
  session.cancelled = NO;
  session.localModifierMonitor =
    [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskFlagsChanged | NSEventMaskKeyDown
                                          handler:^NSEvent*(NSEvent* event) {
                                            if (MarkEscapeForSession(sessionId, event)) return nil;
                                            MarkControlReleaseForSession(sessionId, event);
                                            return event;
                                          }];
  session.globalModifierMonitor =
      [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskFlagsChanged
                                             handler:^(NSEvent* event) {
    MarkControlReleaseForSession(sessionId, event);
  }];
}

bool EndSwitcherSession(NSString* sessionId) {
  BSTabSwitcherSession* session = SwitcherSessions()[sessionId];
  if (!session) {
    return false;
  }
  RemoveControlReleaseMonitors(session);
  [session.panel orderOut:nil];
  [SwitcherSessions() removeObjectForKey:sessionId];
  return true;
}

bool StartSwitcherSession(NSString* sessionId,
                          NSView* sourceView,
                          NSDictionary* payload) {
  if (!sessionId || !sourceView || !payload) {
    return false;
  }

  NSWindow* sourceWindow = sourceView.window;
  NSDictionary* boundsDict = payload[kBoundsKey];
  if (!sourceWindow || ![boundsDict isKindOfClass:[NSDictionary class]]) {
    return false;
  }

  EndSwitcherSession(sessionId);

  const NSRect frame = ScreenRectToCocoaRect(boundsDict);
  if (frame.size.width <= 0 || frame.size.height <= 0) {
    return false;
  }
  NSAppearance* sourceAppearance = sourceWindow.effectiveAppearance;
  if (!sourceAppearance) {
    sourceAppearance = NSApp.effectiveAppearance;
  }
  const BOOL usesDarkAppearance = AppearanceUsesDarkMode(sourceAppearance);

  NSPanel* panel = [[NSPanel alloc]
      initWithContentRect:frame
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  [panel setOpaque:NO];
  [panel setBackgroundColor:NSColor.clearColor];
  [panel setHasShadow:NO];
  [panel setIgnoresMouseEvents:YES];
  [panel setFloatingPanel:YES];
  [panel setHidesOnDeactivate:NO];
  [panel setReleasedWhenClosed:NO];
  [panel setCollectionBehavior:
      NSWindowCollectionBehaviorCanJoinAllSpaces |
      NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorTransient];
  [panel setLevel:NSStatusWindowLevel];
  [panel setAppearance:sourceAppearance];

  BSTabSwitcherContentView* content = [[BSTabSwitcherContentView alloc]
      initWithPayload:payload
        containerSize:NSMakeSize(frame.size.width, frame.size.height)
   usesDarkAppearance:usesDarkAppearance];
  [panel setContentView:content];

  // Intentionally NOT calling [sourceWindow addChildWindow:] — on Electron's
  // transparent/vibrancy host windows it leaves AppKit holding a half-cleaned
  // reference that crashes later when the host re-lays out (e.g. on Cmd+T).
  // A top-level floating panel positioned over the source window is enough
  // for the brief Ctrl-hold lifetime of this overlay.
  [panel orderFrontRegardless];

  BSTabSwitcherSession* session = [[BSTabSwitcherSession alloc] init];
  session.sourceWindow = sourceWindow;
  session.panel = panel;
  session.contentView = content;
  SwitcherSessions()[sessionId] = session;
  InstallControlReleaseMonitors(sessionId, session);
  return true;
}

bool UpdateSwitcherSession(NSString* sessionId, NSDictionary* payload) {
  BSTabSwitcherSession* session = SwitcherSessions()[sessionId];
  if (!session) {
    return false;
  }
  NSWindow* sourceWindow = session.sourceWindow;
  NSAppearance* sourceAppearance = sourceWindow.effectiveAppearance;
  if (!sourceAppearance) {
    sourceAppearance = session.panel.effectiveAppearance ?: NSApp.effectiveAppearance;
  }
  const BOOL usesDarkAppearance = AppearanceUsesDarkMode(sourceAppearance);
  [session.panel setAppearance:sourceAppearance];

  NSDictionary* boundsDict = payload[kBoundsKey];
  if ([boundsDict isKindOfClass:[NSDictionary class]]) {
    const NSRect frame = ScreenRectToCocoaRect(boundsDict);
    [session.panel setFrame:frame display:NO];
    [session.contentView applyPayload:payload
                        containerSize:NSMakeSize(frame.size.width,
                                                  frame.size.height)
                   usesDarkAppearance:usesDarkAppearance];
  } else {
    NSSize size = session.panel.frame.size;
    [session.contentView applyPayload:payload
                        containerSize:size
                   usesDarkAppearance:usesDarkAppearance];
  }
  return true;
}

bool SetSwitcherSelectedIndex(NSString* sessionId, NSInteger index) {
  BSTabSwitcherSession* session = SwitcherSessions()[sessionId];
  if (!session) {
    return false;
  }
  [session.contentView applySelectedIndex:index animated:YES];
  return true;
}

bool IsControlModifierPressedNow() {
  const CGEventFlags flags =
      CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState);
  return (flags & kCGEventFlagMaskControl) != 0;
}

bool ConsumeControlModifierRelease(NSString* sessionId) {
  BSTabSwitcherSession* session = SwitcherSessions()[sessionId];
  if (!session || !session.controlReleased) {
    return false;
  }
  session.controlReleased = NO;
  return true;
}

bool ConsumeCancellation(NSString* sessionId) {
  BSTabSwitcherSession* session = SwitcherSessions()[sessionId];
  if (!session || !session.cancelled) return false;
  session.cancelled = NO;
  return true;
}

}  // namespace

// =============================================================================
// N-API entry points
// =============================================================================

napi_value StartSwitcher(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 3) {
    return CreateBoolean(env, false);
  }
  NSString* sessionId = GetStringArgument(env, args[0]);
  NSView* sourceView = SourceViewFromHandleBuffer(env, args[1]);
  NSDictionary* payload = ParseJsonPayload(GetStringArgument(env, args[2]));

  const bool result = RunBoolOnMainThread(^bool {
    @autoreleasepool {
      return StartSwitcherSession(sessionId, sourceView, payload);
    }
  });
  return CreateBoolean(env, result);
}

napi_value UpdateSwitcher(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 2) {
    return CreateBoolean(env, false);
  }
  NSString* sessionId = GetStringArgument(env, args[0]);
  NSDictionary* payload = ParseJsonPayload(GetStringArgument(env, args[1]));

  const bool result = RunBoolOnMainThread(^bool {
    @autoreleasepool {
      return UpdateSwitcherSession(sessionId, payload);
    }
  });
  return CreateBoolean(env, result);
}

napi_value SetSelectedIndex(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 2) {
    return CreateBoolean(env, false);
  }
  NSString* sessionId = GetStringArgument(env, args[0]);
  int32_t index = 0;
  napi_get_value_int32(env, args[1], &index);

  const bool result = RunBoolOnMainThread(^bool {
    @autoreleasepool {
      return SetSwitcherSelectedIndex(sessionId, (NSInteger)index);
    }
  });
  return CreateBoolean(env, result);
}

napi_value EndSwitcher(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 1) {
    return CreateBoolean(env, false);
  }
  NSString* sessionId = GetStringArgument(env, args[0]);

  const bool result = RunBoolOnMainThread(^bool {
    @autoreleasepool {
      return EndSwitcherSession(sessionId);
    }
  });
  return CreateBoolean(env, result);
}

napi_value ConsumeControlModifierReleaseEvent(napi_env env,
                                              napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 1) {
    return CreateBoolean(env, false);
  }
  NSString* sessionId = GetStringArgument(env, args[0]);

  const bool result = RunBoolOnMainThread(^bool {
    @autoreleasepool {
      return ConsumeControlModifierRelease(sessionId);
    }
  });
  return CreateBoolean(env, result);
}

napi_value IsControlModifierPressed(napi_env env, napi_callback_info info) {
  const bool result = RunBoolOnMainThread(^bool {
    @autoreleasepool {
      return IsControlModifierPressedNow();
    }
  });
  return CreateBoolean(env, result);
}

napi_value ConsumeCancellationEvent(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 1) return CreateBoolean(env, false);
  NSString* sessionId = GetStringArgument(env, args[0]);
  return CreateBoolean(env, RunBoolOnMainThread(^bool {
    @autoreleasepool {
      return ConsumeCancellation(sessionId);
    }
  }));
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    {"consumeCancellation", nullptr, ConsumeCancellationEvent, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"consumeControlModifierRelease", nullptr, ConsumeControlModifierReleaseEvent, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"endSession", nullptr, EndSwitcher, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"isControlModifierPressed", nullptr, IsControlModifierPressed, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"setSelectedIndex", nullptr, SetSelectedIndex, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"startSession", nullptr, StartSwitcher, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"updateSession", nullptr, UpdateSwitcher, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)

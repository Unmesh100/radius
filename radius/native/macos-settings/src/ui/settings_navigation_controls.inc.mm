// Explicit navigation geometry. AppKit's source-list/search defaults vary by
// OS release and do not match the compact settings design.
@interface RadiusSettingsSearchCell : NSTextFieldCell
@end

// The selected lens is a persistent native glass view below the cell's labels.
// AppKit continues to own tracking, keyboard selection and target/action.
@interface RadiusSettingsSegmentedControl : NSSegmentedControl
@property(nonatomic, strong) RadiusSettingsGlassBackdrop* selectionGlass;
@property(nonatomic) BOOL selectionPositioned;
@property(nonatomic) NSInteger presentedSegment;
@property(nonatomic) CFTimeInterval selectionDeadline;
@property(nonatomic) CFTimeInterval selectionStartTime;
@property(nonatomic) NSRect selectionStartFrame;
- (void)updateSelectionAnimated:(BOOL)animated;
- (BOOL)allowsSelectionMotion;
- (NSDictionary*)selectionMotionState;
- (void)restoreSelectionMotion:(NSDictionary*)state;
@end
@interface RadiusSettingsSegmentedCell : NSSegmentedCell
@end
@implementation RadiusSettingsSegmentedCell
- (void)setSelectedSegment:(NSInteger)segment {
  [super setSelectedSegment:segment];
  [(RadiusSettingsSegmentedControl*)self.controlView updateSelectionAnimated:YES];
}
- (void)setSelected:(BOOL)selected forSegment:(NSInteger)segment {
  [super setSelected:selected forSegment:segment];
  [(RadiusSettingsSegmentedControl*)self.controlView updateSelectionAnimated:YES];
}
- (void)drawWithFrame:(NSRect)frame inView:(NSView*)view {
  [(RadiusSettingsSegmentedControl*)view updateSelectionAnimated:YES];
  if (!RadiusSettingsControlBackdrop(view)) {
    NSBezierPath* capsule = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(frame,0.5,0.5) xRadius:16 yRadius:16];
    [[NSColor.labelColor colorWithAlphaComponent:0.035] setFill]; [capsule fill];
    [[NSColor.labelColor colorWithAlphaComponent:0.16] setStroke]; capsule.lineWidth = 0.5; [capsule stroke];
  }
  CGFloat width = (frame.size.width-6)/MAX(1,self.segmentCount);
  for (NSInteger index=0; index<self.segmentCount; index++) {
    NSRect segment = NSMakeRect(frame.origin.x+3+index*width,frame.origin.y+3,width,frame.size.height-6);
    NSDictionary* attributes = @{NSFontAttributeName:[NSFont systemFontOfSize:12],
      NSForegroundColorAttributeName:!self.enabled ? NSColor.tertiaryLabelColor : [self isSelectedForSegment:index] ? NSColor.labelColor : NSColor.secondaryLabelColor};
    NSImage* icon = [self imageForSegment:index];
    if (icon) {
      icon = [icon imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPaletteColors:@[attributes[NSForegroundColorAttributeName]]]] ?: icon;
      NSSize original=icon.size; CGFloat scale=MIN(13/MAX(1,original.width),13/MAX(1,original.height));
      NSSize fitted=NSMakeSize(original.width*scale,original.height*scale);
      [icon drawInRect:NSMakeRect(NSMidX(segment)-fitted.width/2,NSMidY(segment)-fitted.height/2,fitted.width,fitted.height)
        fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1 respectFlipped:YES hints:nil];
      continue;
    }
    NSString* label = [self labelForSegment:index]; NSSize size = [label sizeWithAttributes:attributes];
    [label drawAtPoint:NSMakePoint(NSMidX(segment)-size.width/2,NSMidY(segment)-size.height/2) withAttributes:attributes];
  }
}
@end

@implementation RadiusSettingsSegmentedControl
+ (Class)cellClass { return RadiusSettingsSegmentedCell.class; }
- (BOOL)allowsSelectionMotion {
  return self.window.visible && !self.hiddenOrHasHiddenAncestor && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
}
- (NSRect)selectionTargetFrame {
  CGFloat width = (self.bounds.size.width-6)/MAX(1,self.segmentCount);
  return NSMakeRect(self.frame.origin.x+3+self.selectedSegment*width,self.frame.origin.y+3,width,MAX(0,self.bounds.size.height-6));
}
- (NSRect)visibleSelectionFrame {
  CALayer* presentation = self.selectionGlass.layer.presentationLayer;
  if (presentation) {
    // AppKit may flatten non-layer-backed row views into an ancestor's backing
    // layer. Presentation frames are in that layer space, not the row's space.
    NSRect model=self.selectionGlass.frame;
    CGRect layerFrame=self.selectionGlass.layer.frame,visible=presentation.frame;
    return NSMakeRect(model.origin.x+visible.origin.x-layerFrame.origin.x,
      model.origin.y+visible.origin.y-layerFrame.origin.y,visible.size.width,visible.size.height);
  }
  CFTimeInterval now=CACurrentMediaTime();
  if (self.selectionDeadline > now) {
    CGFloat progress=RadiusSettingsSelectionProgress((now-self.selectionStartTime)/(self.selectionDeadline-self.selectionStartTime));
    NSRect from=self.selectionStartFrame,target=self.selectionGlass.frame;
    return NSMakeRect(from.origin.x+(target.origin.x-from.origin.x)*progress,
      from.origin.y+(target.origin.y-from.origin.y)*progress,
      from.size.width+(target.size.width-from.size.width)*progress,
      from.size.height+(target.size.height-from.size.height)*progress);
  }
  return self.selectionGlass.frame;
}
- (void)placeSelectionFrom:(NSRect)from to:(NSRect)target duration:(CFTimeInterval)duration beginTime:(CFTimeInterval)beginTime {
  CALayer* layer = self.selectionGlass.layer;
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  [layer removeAllAnimations]; self.selectionGlass.frame = target;
  [self.selectionGlass layoutSubtreeIfNeeded];
  [CATransaction commit];
  self.selectionDeadline = 0;
  if (duration <= 0 || NSEqualRects(from,target)) return;
  CABasicAnimation* position = [CABasicAnimation animationWithKeyPath:@"position"];
  CGPoint anchor = layer.anchorPoint;
  position.fromValue = [NSValue valueWithPoint:NSMakePoint(
    layer.position.x+from.origin.x-target.origin.x+(from.size.width-target.size.width)*anchor.x,
    layer.position.y+from.origin.y-target.origin.y+(from.size.height-target.size.height)*anchor.y)];
  position.toValue = [NSValue valueWithPoint:NSPointFromCGPoint(layer.position)];
  position.duration = duration;
  position.beginTime = [layer convertTime:beginTime fromLayer:nil];
  // The measured translation curve keeps a constant lens width throughout
  // the transition; this is not an inferred SwiftUI spring.
  position.timingFunction = RadiusSettingsSelectionTimingFunction();
  [layer addAnimation:position forKey:@"settings.selection.position"];
  if (!NSEqualSizes(from.size,target.size)) {
    CABasicAnimation* size = [position copy]; size.keyPath = @"bounds.size";
    size.fromValue = [NSValue valueWithSize:from.size]; size.toValue = [NSValue valueWithSize:target.size];
    [layer addAnimation:size forKey:@"settings.selection.size"];
  }
  self.selectionStartFrame = from; self.selectionStartTime = beginTime;
  self.selectionDeadline = beginTime+duration;
}
- (void)placeSelectionFrom:(NSRect)from to:(NSRect)target duration:(CFTimeInterval)duration {
  [self placeSelectionFrom:from to:target duration:duration beginTime:CACurrentMediaTime()];
}
- (void)updateSelectionAnimated:(BOOL)animated {
  if (!self.superview || self.segmentCount < 1 || self.bounds.size.width <= 6) return;
  if (!self.selectionGlass) {
    self.selectionGlass = [[RadiusSettingsGlassBackdrop alloc] initWithFrame:NSZeroRect cornerRadius:13];
    self.selectionGlass.wantsLayer = YES;
    if (@available(macOS 26.0,*)) ((NSGlassEffectView*)self.selectionGlass.effect).tintColor = [NSColor.whiteColor colorWithAlphaComponent:0.12];
    [self.superview addSubview:self.selectionGlass positioned:NSWindowBelow relativeTo:self];
  }
  self.selectionGlass.hidden = self.hidden || self.selectedSegment < 0;
  if (self.selectedSegment < 0) return;
  NSRect target = [self selectionTargetFrame];
  BOOL changed = !NSEqualRects(self.selectionGlass.frame,target);
  if (![self allowsSelectionMotion]) { [self.selectionGlass.layer removeAllAnimations]; self.selectionDeadline = 0; }
  if (!changed && self.selectionPositioned) return;
  NSRect from = [self visibleSelectionFrame];
  BOOL animate = animated && self.selectionPositioned && self.presentedSegment != self.selectedSegment && [self allowsSelectionMotion];
  [self placeSelectionFrom:from to:target duration:animate ? RadiusSettingsSelectionDuration : 0];
  self.presentedSegment = self.selectedSegment; self.selectionPositioned = YES;
}
- (NSDictionary*)selectionMotionState {
  if (!self.selectionPositioned || !self.identifier.length || self.selectedSegment < 0) return nil;
  NSRect frame = [self visibleSelectionFrame]; CGFloat width = MAX(1,self.bounds.size.width-6);
  return @{@"x":@((frame.origin.x-self.frame.origin.x-3)/width),@"width":@(frame.size.width/width),
    @"startX":@((self.selectionStartFrame.origin.x-self.frame.origin.x-3)/width),
    @"startWidth":@(self.selectionStartFrame.size.width/width),@"startTime":@(self.selectionStartTime),
    @"target":@(self.presentedSegment),@"deadline":@(self.selectionDeadline)};
}
- (void)restoreSelectionMotion:(NSDictionary*)state {
  if (!state || ![self allowsSelectionMotion] || self.selectedSegment < 0) return;
  [self updateSelectionAnimated:NO];
  BOOL sameTarget = [state[@"target"] integerValue] == self.selectedSegment;
  CFTimeInterval now = CACurrentMediaTime();
  // Resume the original timeline, including its easing phase. Restarting the
  // curve from the visible frame causes a second acceleration on every snapshot.
  CFTimeInterval beginTime = sameTarget ? [state[@"startTime"] doubleValue] : now;
  CFTimeInterval duration = sameTarget ? [state[@"deadline"] doubleValue]-beginTime : RadiusSettingsSelectionDuration;
  if (duration <= 0 || beginTime+duration <= now) return;
  NSRect target = [self selectionTargetFrame]; NSRect from = target;
  from.origin.x = self.frame.origin.x+3+[state[sameTarget ? @"startX" : @"x"] doubleValue]*(self.bounds.size.width-6);
  from.size.width = [state[sameTarget ? @"startWidth" : @"width"] doubleValue]*(self.bounds.size.width-6);
  [self placeSelectionFrom:from to:target duration:duration beginTime:beginTime];
}
- (BOOL)sendAction:(SEL)action to:(id)target {
  [self updateSelectionAnimated:YES];
  return [super sendAction:action to:target];
}
- (void)viewWillMoveToSuperview:(NSView*)newSuperview {
  RadiusSettingsRemoveControlBackdrop(self);
  [self.selectionGlass removeFromSuperview]; self.selectionGlass = nil; self.selectionPositioned = NO;
  [super viewWillMoveToSuperview:newSuperview];
}
- (void)viewDidMoveToSuperview {
  [super viewDidMoveToSuperview]; RadiusSettingsUpdateControlBackdrop(self,16); [self updateSelectionAnimated:NO];
}
- (void)setFrame:(NSRect)frame { [super setFrame:frame]; RadiusSettingsUpdateControlBackdrop(self,16); [self updateSelectionAnimated:NO]; }
- (void)setFrameSize:(NSSize)size { [super setFrameSize:size]; RadiusSettingsUpdateControlBackdrop(self,16); [self updateSelectionAnimated:NO]; }
- (void)setFrameOrigin:(NSPoint)origin { [super setFrameOrigin:origin]; RadiusSettingsUpdateControlBackdrop(self,16); [self updateSelectionAnimated:NO]; }
- (void)setHidden:(BOOL)hidden { [super setHidden:hidden]; RadiusSettingsControlBackdrop(self).hidden = hidden; self.selectionGlass.hidden = hidden || self.selectedSegment < 0; if (hidden) { [self.selectionGlass.layer removeAllAnimations]; self.selectionDeadline = 0; } }
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance]; self.needsDisplay = YES;
  self.selectionGlass.appearance = self.appearance;
}
@end

@interface RadiusSidebarPositionControl : NSSegmentedControl
@end

@implementation RadiusSidebarPositionControl {
  NSNumber* _pressedCard;
}
- (BOOL)isFlipped {
  return YES;
}

- (NSRect)cardFrameForSegment:(NSInteger)segment {
  CGFloat width = NSWidth(self.bounds) / self.segmentCount;
  return NSInsetRect(NSMakeRect(NSMinX(self.bounds) + segment * width, NSMinY(self.bounds),
                       width, NSHeight(self.bounds)),
    3, 2);
}

- (NSInteger)cardAtPoint:(NSPoint)point {
  for (NSInteger i = 0; i < self.segmentCount; i++) {
    // Include the outer pixel of the drawn selection border.
    if (NSPointInRect(point, NSInsetRect([self cardFrameForSegment:i], -1, -1))) return i;
  }
  return NSNotFound;
}

- (NSView*)hitTest:(NSPoint)point {
  if (self.hidden || !NSPointInRect([self convertPoint:point fromView:self.superview], self.bounds)) return nil;
  return self;
}

- (void)mouseDown:(NSEvent*)event {
  NSInteger card = [self cardAtPoint:[self convertPoint:event.locationInWindow fromView:nil]];
  _pressedCard = self.enabled && card != NSNotFound && [self isEnabledForSegment:card] ? @(card) : nil;
}

- (void)mouseUp:(NSEvent*)event {
  NSNumber* pressed = _pressedCard;
  _pressedCard = nil;
  NSInteger card = [self cardAtPoint:[self convertPoint:event.locationInWindow fromView:nil]];
  if (!pressed || card != pressed.integerValue || !self.enabled || ![self isEnabledForSegment:card]) return;
  self.selectedSegment = card;
  self.needsDisplay = YES;
  [self sendAction:self.action to:self.target];
}

- (void)drawRect:(NSRect)dirtyRect {
  NSColor* accent = NSColor.controlAccentColor;
  for (NSInteger i = 0; i < self.segmentCount; i++) {
    BOOL selected = self.selectedSegment == i;
    NSRect tile = [self cardFrameForSegment:i];
    NSBezierPath* border = [NSBezierPath bezierPathWithRoundedRect:tile xRadius:9 yRadius:9];
    [NSColor.controlBackgroundColor setFill];
    [border fill];
    [(selected ? accent : NSColor.separatorColor) setStroke];
    border.lineWidth = selected ? 2 : 1;
    [border stroke];

    NSRect window = NSMakeRect(NSMinX(tile) + 9, NSMinY(tile) + 8, NSWidth(tile) - 18, NSHeight(tile) - 36);
    NSBezierPath* outline = [NSBezierPath bezierPathWithRoundedRect:window xRadius:5 yRadius:5];
    [NSGraphicsContext saveGraphicsState];
    [outline addClip];
    [NSColor.textBackgroundColor setFill];
    NSRectFill(window);
    CGFloat railWidth = round(NSWidth(window) * 0.28);
    CGFloat railX = i == 0 ? NSMinX(window) : NSMaxX(window) - railWidth;
    [[accent colorWithAlphaComponent:0.14] setFill];
    NSRectFill(NSMakeRect(railX, NSMinY(window), railWidth, NSHeight(window)));
    for (NSInteger row = 0; row < 3; row++) {
      [[accent colorWithAlphaComponent:row == 0 ? 0.65 : 0.3] setFill];
      NSRect bar = NSMakeRect(railX + 4, NSMinY(window) + 8 + row * 7, railWidth - 8, 3);
      [[NSBezierPath bezierPathWithRoundedRect:bar xRadius:1.5 yRadius:1.5] fill];
    }
    CGFloat pageX = i == 0 ? railX + railWidth : NSMinX(window);
    [NSColor.separatorColor setFill];
    NSRectFill(NSMakeRect(pageX + 6, NSMinY(window) + 9, NSWidth(window) * 0.36, 2));
    NSRectFill(NSMakeRect(pageX + 6, NSMinY(window) + 16, NSWidth(window) * 0.48, 2));
    [NSGraphicsContext restoreGraphicsState];
    [NSColor.separatorColor setStroke];
    [outline stroke];

    NSString* label = [self labelForSegment:i];
    NSDictionary* attrs = @{NSFontAttributeName : [NSFont systemFontOfSize:12],
      NSForegroundColorAttributeName : NSColor.labelColor};
    NSSize size = [label sizeWithAttributes:attrs];
    CGFloat x = NSMidX(tile) - size.width / 2;
    CGFloat y = NSMaxY(tile) - 14;
    [label drawAtPoint:NSMakePoint(x, y - size.height / 2) withAttributes:attrs];
  }
}
@end

static void RadiusSettingsCollectSegmentControls(NSView* view, NSMutableDictionary* controls) {
  if ([view isKindOfClass:NSSegmentedControl.class] && view.identifier.length) controls[view.identifier] = view;
  for (NSView* child in view.subviews) RadiusSettingsCollectSegmentControls(child,controls);
}
static void RadiusSettingsCaptureSegmentMotion(NSView* view, NSMutableDictionary* states) {
  if ([view isKindOfClass:RadiusSettingsSegmentedControl.class]) {
    RadiusSettingsSegmentedControl* control = (RadiusSettingsSegmentedControl*)view;
    NSDictionary* state = [control selectionMotionState]; if (state) states[control.identifier] = state;
  }
  for (NSView* child in view.subviews) RadiusSettingsCaptureSegmentMotion(child,states);
}
static void RadiusSettingsRestoreSegmentMotion(NSView* view, NSDictionary* states) {
  if ([view isKindOfClass:RadiusSettingsSegmentedControl.class]) {
    RadiusSettingsSegmentedControl* control = (RadiusSettingsSegmentedControl*)view;
    [control restoreSelectionMotion:states[control.identifier ?: @""]];
  }
  for (NSView* child in view.subviews) RadiusSettingsRestoreSegmentMotion(child,states);
}
@implementation RadiusSettingsSearchCell
- (NSRect)drawingRectForBounds:(NSRect)bounds {
  return NSMakeRect(bounds.origin.x + 30, bounds.origin.y + floor((bounds.size.height - 18) / 2), MAX(1, bounds.size.width - 56), 18);
}
- (void)selectWithFrame:(NSRect)frame inView:(NSView*)view editor:(NSText*)editor delegate:(id)delegate start:(NSInteger)start length:(NSInteger)length {
  [super selectWithFrame:[self drawingRectForBounds:frame] inView:view editor:editor delegate:delegate start:start length:length];
}
- (void)editWithFrame:(NSRect)frame inView:(NSView*)view editor:(NSText*)editor delegate:(id)delegate event:(NSEvent*)event {
  [super editWithFrame:[self drawingRectForBounds:frame] inView:view editor:editor delegate:delegate event:event];
}
@end

@interface RadiusSettingsSearchField : NSTextField
@property(nonatomic, strong) NSButton* clearButton;
@property(nonatomic) BOOL plainFilter;
@end
@implementation RadiusSettingsSearchField

- (void)viewWillMoveToSuperview:(NSView*)newSuperview {
  RadiusSettingsRemoveControlBackdrop(self);
  [super viewWillMoveToSuperview:newSuperview];
}
- (void)viewDidMoveToSuperview { [super viewDidMoveToSuperview]; if (!self.plainFilter) RadiusSettingsUpdateControlBackdrop(self, 16); }
- (void)setFrame:(NSRect)frame { [super setFrame:frame]; if (!self.plainFilter) RadiusSettingsUpdateControlBackdrop(self, 16); }
- (void)setFrameSize:(NSSize)size { [super setFrameSize:size]; if (!self.plainFilter) RadiusSettingsUpdateControlBackdrop(self, 16); }
- (void)setFrameOrigin:(NSPoint)origin { [super setFrameOrigin:origin]; if (!self.plainFilter) RadiusSettingsUpdateControlBackdrop(self, 16); }
- (void)setHidden:(BOOL)hidden { [super setHidden:hidden]; RadiusSettingsControlBackdrop(self).hidden = hidden; }
- (void)setPlainFilter:(BOOL)plainFilter {
  _plainFilter = plainFilter;
  if (plainFilter) RadiusSettingsRemoveControlBackdrop(self);
  else RadiusSettingsUpdateControlBackdrop(self,16);
  self.needsDisplay = YES;
}
+ (Class)cellClass {
  return RadiusSettingsSearchCell.class;
}
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  if (!self) return nil;
  self.bezeled = NO;
  self.bordered = NO;
  self.drawsBackground = NO;
  self.focusRingType = NSFocusRingTypeNone;
  self.font = [NSFont systemFontOfSize:13];
  self.cell.usesSingleLineMode = YES;
  self.cell.scrollable = YES;
  self.placeholderString = @"Search";
  self.clearButton = [NSButton buttonWithImage:[NSImage imageWithSystemSymbolName:@"xmark.circle.fill" accessibilityDescription:@"Clear search"] target:self action:@selector(clearSearch:)];
  self.clearButton.bordered = NO;
  self.clearButton.contentTintColor = NSColor.tertiaryLabelColor;
  self.clearButton.imageScaling = NSImageScaleProportionallyDown;
  self.clearButton.hidden = YES;
  [self addSubview:self.clearButton];
  return self;
}
- (void)layout {
  [super layout];
  self.clearButton.frame = NSMakeRect(self.bounds.size.width - 25, floor((self.bounds.size.height - 14) / 2), 14, 14);
}
- (void)setStringValue:(NSString*)value {
  [super setStringValue:value];
  self.clearButton.hidden = value.length == 0;
  self.needsDisplay = YES;
}
- (void)textDidChange:(NSNotification*)notification {
  [super textDidChange:notification];
  self.clearButton.hidden = self.stringValue.length == 0;
}
- (void)clearSearch:(id)sender {
  self.stringValue = @"";
  self.currentEditor.string = @"";
  [self.window makeFirstResponder:self];
  if ([self.delegate respondsToSelector:@selector(controlTextDidChange:)]) {
    [self.delegate controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification object:self]];
  }
}
- (void)drawRect:(NSRect)dirtyRect {
  if (!RadiusSettingsControlBackdrop(self)) {
    NSBezierPath* pill = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 0.5, 0.5) xRadius:16 yRadius:16];
    [[NSColor.textBackgroundColor colorWithAlphaComponent:0.45] setFill];
    [pill fill];
    [[NSColor.labelColor colorWithAlphaComponent:0.17] setStroke];
    pill.lineWidth = 0.5;
    [pill stroke];
  }
  NSImage* lens = [[NSImage imageWithSystemSymbolName:@"magnifyingglass" accessibilityDescription:nil]
    imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPaletteColors:@[ NSColor.secondaryLabelColor ]]];
  [lens setTemplate:NO];
  [lens drawInRect:NSMakeRect(12, floor((self.bounds.size.height - 12) / 2), 12, 12) fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1 respectFlipped:YES hints:nil];
  [super drawRect:dirtyRect];
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  self.needsDisplay = YES;
}
@end

@interface RadiusSettingsSidebarCellView : NSTableCellView
@end
@implementation RadiusSettingsSidebarCellView
- (BOOL)isFlipped {
  return YES;
}
@end

@interface RadiusSettingsSidebarRowView : NSTableRowView
@property(nonatomic) CGFloat topInset;
@property(nonatomic) BOOL hovered;
@property(nonatomic, strong) NSTrackingArea* hoverTrackingArea;
@end
@implementation RadiusSettingsSidebarRowView
- (BOOL)isFlipped {
  return YES;
}
- (NSBackgroundStyle)interiorBackgroundStyle {
  return NSBackgroundStyleNormal;
}
- (NSRect)feedbackRect {
  return NSMakeRect(0, self.topInset + 1, self.bounds.size.width, MAX(0, self.bounds.size.height - self.topInset - 2));
}
- (void)setHovered:(BOOL)hovered {
  if (_hovered == hovered) return;
  _hovered = hovered;
  self.needsDisplay = YES;
}
- (void)refreshHover {
  NSPoint point = [self convertPoint:self.window.mouseLocationOutsideOfEventStream fromView:nil];
  self.hovered = self.window.isKeyWindow && !self.isHiddenOrHasHiddenAncestor &&
    NSPointInRect(point, NSIntersectionRect(self.feedbackRect, self.visibleRect));
}
- (void)updateTrackingAreas {
  [super updateTrackingAreas];
  if (self.hoverTrackingArea) [self removeTrackingArea:self.hoverTrackingArea];
  self.hoverTrackingArea = [[NSTrackingArea alloc]
    initWithRect:NSIntersectionRect(self.feedbackRect, self.visibleRect)
    options:NSTrackingMouseEnteredAndExited | NSTrackingActiveInKeyWindow
    owner:self userInfo:nil];
  [self addTrackingArea:self.hoverTrackingArea];
  [self refreshHover];
}
- (void)mouseEntered:(NSEvent*)event { [self refreshHover]; }
- (void)mouseExited:(NSEvent*)event { self.hovered = NO; }
- (void)windowKeyChanged:(NSNotification*)notification { [self refreshHover]; }
- (void)viewWillMoveToWindow:(NSWindow*)window {
  [NSNotificationCenter.defaultCenter removeObserver:self name:NSWindowDidResignKeyNotification object:self.window];
  [NSNotificationCenter.defaultCenter removeObserver:self name:NSWindowDidBecomeKeyNotification object:self.window];
  self.hovered = NO;
  [super viewWillMoveToWindow:window];
  if (window) {
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowKeyChanged:) name:NSWindowDidResignKeyNotification object:window];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowKeyChanged:) name:NSWindowDidBecomeKeyNotification object:window];
  }
}
- (void)setHidden:(BOOL)hidden {
  [super setHidden:hidden];
  [self refreshHover];
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  self.needsDisplay = YES;
}
- (void)drawBackgroundInRect:(NSRect)dirtyRect {
  [super drawBackgroundInRect:dirtyRect];
  if (self.hovered && !self.selected) {
    [[NSColor.labelColor colorWithAlphaComponent:0.05] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:self.feedbackRect xRadius:8 yRadius:8] fill];
  }
}
- (void)drawSelectionInRect:(NSRect)dirtyRect {
  [[NSColor.labelColor colorWithAlphaComponent:0.09] setFill];
  [[NSBezierPath bezierPathWithRoundedRect:self.feedbackRect xRadius:8 yRadius:8] fill];
}
@end

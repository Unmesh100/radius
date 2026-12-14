// The gesture owns a fractional position. Core Animation composites the original
// artwork; no rasterization or image decoding runs in the scrolling path.
@interface RadiusSettingsAppIconTile : RadiusSettingsActionButton
@property(nonatomic, strong) CALayer* artworkLayer;
@property(nonatomic) CGFloat turn;
@end
@implementation RadiusSettingsAppIconTile
- (BOOL)isFlipped { return YES; }
- (void)setImage:(NSImage*)image {
  [super setImage:image]; self.wantsLayer=YES;
  if (!self.artworkLayer) { self.artworkLayer=[CALayer layer]; self.artworkLayer.contentsGravity=kCAGravityResizeAspect; [self.layer addSublayer:self.artworkLayer]; }
  self.artworkLayer.contents=(__bridge id)[image CGImageForProposedRect:nullptr context:nil hints:nil];
}
- (void)drawRect:(NSRect)dirtyRect {}
- (void)layout {
  [super layout];
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  CGFloat size=self.bounds.size.height;
  self.artworkLayer.bounds=CGRectMake(0,0,size,size);
  self.artworkLayer.position=CGPointMake(NSMidX(self.bounds),NSMidY(self.bounds));
  CATransform3D transform=CATransform3DIdentity; transform.m34=-1.0/900;
  self.artworkLayer.transform=CATransform3DRotate(transform,self.turn,0,1,0);
  [CATransaction commit];
}
- (void)scrollWheel:(NSEvent*)event { [self.superview scrollWheel:event]; }
- (void)mouseDown:(NSEvent*)event {
  // Let the gallery distinguish a click from a continuous drag over the artwork.
  [self.target performSelector:@selector(trackIconDrag:) withObject:event];
}
@end

@interface RadiusSettingsAppIconDot : RadiusSettingsActionButton
@end
@implementation RadiusSettingsAppIconDot
- (void)drawRect:(NSRect)dirtyRect {
  NSRect dot=NSMakeRect((self.bounds.size.width-5)/2,(self.bounds.size.height-5)/2,5,5);
  if (self.state==NSControlStateValueOn) { [NSColor.labelColor setFill]; [[NSBezierPath bezierPathWithOvalInRect:dot] fill]; }
  else { [[NSColor.labelColor colorWithAlphaComponent:0.24] setStroke]; NSBezierPath* path=[NSBezierPath bezierPathWithOvalInRect:dot]; path.lineWidth=0.7; [path stroke]; }
}
@end

@class RadiusSettingsAppIconPicker;
@interface RadiusAppIconFrameTarget : NSObject
@property(nonatomic, weak) RadiusSettingsAppIconPicker* owner;
- (void)tick:(id)sender;
@end

@interface RadiusSettingsAppIconPicker : FlippedView
@property(nonatomic, copy) NSArray<NSDictionary*>* options;
@property(nonatomic, copy) NSString* previewId;
@property(nonatomic, strong) NSMutableArray<RadiusSettingsAppIconTile*>* tiles;
@property(nonatomic, strong) NSMutableArray<RadiusSettingsAppIconDot*>* dots;
@property(nonatomic, strong) NSTextField* nameLabel;
@property(nonatomic, strong) RadiusSettingsActionButton* chooseButton;
@property(nonatomic) CGFloat position;
@property(nonatomic) CGFloat rawPosition;
@property(nonatomic) CGFloat settleFrom;
@property(nonatomic) CGFloat settleTarget;
@property(nonatomic) CFTimeInterval settleStart;
@property(nonatomic) BOOL settling;
@property(nonatomic) BOOL trackingGesture;
@property(nonatomic) NSInteger gestureAxis;
@property(nonatomic, strong) id frameLink;
@property(nonatomic, strong) NSTimer* frameTimer;
@property(nonatomic, strong) NSTimer* wheelEndTimer;
@property(nonatomic, strong) RadiusAppIconFrameTarget* frameTarget;
- (void)browseIndex:(NSInteger)index animated:(BOOL)animated;
- (void)arrange;
- (void)advanceSettlementAtTime:(CFTimeInterval)now;
- (void)trackIconDrag:(NSEvent*)event;
@end
@implementation RadiusAppIconFrameTarget
- (void)tick:(id)sender { [self.owner advanceSettlementAtTime:CACurrentMediaTime()]; }
@end

// User-requested smooth settling is deliberately slower than the 80 ms
// feedback token. Tracking itself has no duration or delay; it follows input.
static constexpr CFTimeInterval RadiusAppIconSettleDuration=0.32;
static NSComparisonResult RadiusAppIconDepthOrder(__kindof NSView* a,__kindof NSView* b,void* context) {
  CGFloat left=[a isKindOfClass:RadiusSettingsAppIconTile.class] ? a.layer.zPosition : 20;
  CGFloat right=[b isKindOfClass:RadiusSettingsAppIconTile.class] ? b.layer.zPosition : 20;
  return left<right ? NSOrderedAscending : left>right ? NSOrderedDescending : NSOrderedSame;
}
@implementation RadiusSettingsAppIconPicker
- (instancetype)initWithFrame:(NSRect)frame {
  if ((self=[super initWithFrame:frame])) {
    self.wantsLayer=YES; self.layer.cornerRadius=12; self.layer.masksToBounds=YES;
    _tiles=[NSMutableArray array]; _dots=[NSMutableArray array];
    _nameLabel=[NSTextField labelWithString:@""]; _nameLabel.font=[NSFont systemFontOfSize:17 weight:NSFontWeightSemibold]; _nameLabel.alignment=NSTextAlignmentCenter;
    [self addSubview:_nameLabel];
    _chooseButton=[RadiusSettingsActionButton buttonWithTitle:@"Choose" target:self action:@selector(choose:)]; [self addSubview:_chooseButton];
    self.accessibilityLabel=@"App icons";
    [NSNotificationCenter.defaultCenter addObserver:self
                                           selector:@selector(pickerAppDidBecomeActive:)
                                               name:NSApplicationDidBecomeActiveNotification
                                             object:NSApp];
  } return self;
}
- (BOOL)acceptsFirstResponder { return YES; }
- (void)drawRect:(NSRect)dirtyRect {
  [[NSColor.labelColor colorWithAlphaComponent:0.025] setFill]; [[NSBezierPath bezierPathWithRoundedRect:self.bounds xRadius:12 yRadius:12] fill];
}
- (NSInteger)previewIndex {
  NSUInteger index=[self.options indexOfObjectPassingTest:^BOOL(NSDictionary* option,NSUInteger idx,BOOL* stop){ return [option[@"id"] isEqual:self.previewId]; }];
  return index==NSNotFound ? 0 : (NSInteger)index;
}
- (void)stopSettlement {
  self.settling=NO;
  if (@available(macOS 14.0,*)) [(CADisplayLink*)self.frameLink invalidate];
  self.frameLink=nil; [self.frameTimer invalidate]; self.frameTimer=nil;
}
- (void)viewWillMoveToWindow:(NSWindow*)window {
  if (!window) { [self stopSettlement]; [self.wheelEndTimer invalidate]; self.wheelEndTimer=nil; }
  [super viewWillMoveToWindow:window];
}
- (void)dealloc { [self.frameTimer invalidate]; [self.wheelEndTimer invalidate]; if (@available(macOS 14.0,*)) [(CADisplayLink*)self.frameLink invalidate]; }
// Icon Services renders the bundle's catalog in the system icon style even
// while a different Dock icon is selected. Ask for a Retina-sized rendition.
- (void)refreshBundleArtwork {
  if (@available(macOS 26.0, *)) {
    NSBundle* bundle = NSBundle.mainBundle;
    if (![[bundle objectForInfoDictionaryKey:@"CFBundleIconName"] isEqual:@"AppIcon"]) return;
    for (RadiusSettingsAppIconTile* tile in self.tiles) {
      if (![self.options[tile.tag][@"id"] isEqual:@"cobalt"]) continue;
      NSImage* image = [NSWorkspace.sharedWorkspace iconForFile:bundle.bundlePath];
      NSRect rect = NSMakeRect(0, 0, 512, 512);
      CGImageRef rendition = [image CGImageForProposedRect:&rect context:nil hints:nil];
      if (rendition) tile.image = [[NSImage alloc] initWithCGImage:rendition size:rect.size];
      break;
    }
  }
}
- (void)pickerAppDidBecomeActive:(NSNotification*)notification {
  [self refreshBundleArtwork];
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  [self refreshBundleArtwork];
}
- (void)setOptions:(NSArray<NSDictionary*>*)options {
  BOOL sameArtwork=self.options.count==options.count;
  for (NSUInteger i=0;sameArtwork && i<options.count;i++) sameArtwork=[self.options[i][@"id"] isEqual:options[i][@"id"]] && [self.options[i][@"imagePath"] isEqual:options[i][@"imagePath"]];
  _options=[options copy];
  if (!sameArtwork) {
    [self stopSettlement]; self.trackingGesture=NO;
    for (NSView* view in self.tiles) [view removeFromSuperview]; for (NSView* view in self.dots) [view removeFromSuperview];
    [self.tiles removeAllObjects]; [self.dots removeAllObjects];
    for (NSUInteger i=0;i<options.count;i++) {
      NSDictionary* option=options[i];
      RadiusSettingsAppIconTile* tile=[RadiusSettingsAppIconTile buttonWithTitle:@"" target:self action:@selector(browse:)];
      tile.tag=i; tile.image=[[NSImage alloc] initWithContentsOfFile:NativeString(option[@"imagePath"],@"")];
      tile.accessibilityLabel=NativeString(option[@"label"],@""); tile.toolTip=tile.accessibilityLabel;
      [self.tiles addObject:tile]; [self addSubview:tile];
      RadiusSettingsAppIconDot* dot=[RadiusSettingsAppIconDot buttonWithTitle:@"" target:self action:@selector(browse:)];
      dot.tag=i; dot.accessibilityLabel=[@"Preview " stringByAppendingString:tile.accessibilityLabel];
      [self.dots addObject:dot]; [self addSubview:dot];
    }
  }
  if (!sameArtwork) [self refreshBundleArtwork];
  BOOL hasPreview=NO; for (NSDictionary* option in options) if ([option[@"id"] isEqual:self.previewId]) hasPreview=YES;
  if (!hasPreview) {
    self.previewId=options.firstObject[@"id"];
    for (NSDictionary* option in options) if ([option[@"selected"] boolValue]) self.previewId=option[@"id"];
  }
  if (!sameArtwork || !hasPreview) self.position=self.rawPosition=[self previewIndex];
  [self arrange];
}
- (void)layout { [super layout]; [self arrange]; }
- (CGFloat)iconStride { return MIN(230,self.bounds.size.width*0.43)*0.68; }
- (void)arrange {
  if (!self.options.count) return;
  CGFloat width=self.bounds.size.width, size=MIN(230,width*0.43), center=width/2;
  NSInteger selected=[self previewIndex];
  [CATransaction begin]; [CATransaction setDisableActions:YES];
  for (NSInteger i=0;i<(NSInteger)self.tiles.count;i++) {
    CGFloat offset=i-self.position, distance=fabs(offset), turn=MIN(1,distance);
    // Smoothstep makes scale and rotation continuous, including at the center.
    CGFloat blend=turn*turn*(3-2*turn);
    CGFloat tileSize=size*(1-0.24*blend), angle=(offset>0 ? -1 : 1)*blend;
    CGFloat displacement=(offset<0 ? -1 : 1)*size*(0.22*distance+0.46*tanh(distance*1.6)/tanh(1.6));
    CGFloat tileWidth=tileSize*cos(angle);
    RadiusSettingsAppIconTile* tile=self.tiles[i];
    tile.frame=NSMakeRect(center+displacement-tileWidth/2,48+(size-tileSize)/2,tileWidth,tileSize);
    tile.turn=angle; [tile layout];
    tile.alphaValue=MAX(0,1-0.65*MAX(0,distance-1)); tile.layer.zPosition=10-distance;
    tile.enabled=distance<2.54; tile.hidden=distance>=2.54;
    RadiusSettingsAppIconDot* dot=self.dots[i]; dot.frame=NSMakeRect(center-self.dots.count*14/2+i*14,326,14,24);
    dot.state=i==selected ? NSControlStateValueOn : NSControlStateValueOff; dot.needsDisplay=YES;
  }
  [CATransaction commit];
  [self sortSubviewsUsingFunction:RadiusAppIconDepthOrder context:nullptr];
  NSDictionary* option=self.options[selected];
  self.nameLabel.stringValue=NativeString(option[@"label"],@""); self.nameLabel.frame=NSMakeRect(12,282,width-24,24);
  BOOL current=[option[@"selected"] boolValue]; self.chooseButton.title=current ? @"In the Dock" : @"Choose";
  self.chooseButton.enabled=!current && !self.trackingGesture && !self.settling && option[@"actionPayload"] && ![option[@"disabled"] boolValue];
  self.chooseButton.prominent=self.chooseButton.enabled;
  CGFloat buttonWidth=current ? 94 : 72;
  self.chooseButton.frame=NSMakeRect(center-buttonWidth/2,356,buttonWidth,28); self.chooseButton.needsDisplay=YES;
  self.chooseButton.accessibilityLabel=current ? @"In the Dock" : [@"Choose " stringByAppendingString:self.nameLabel.stringValue]; self.accessibilityValue=self.nameLabel.stringValue;
}
- (void)updatePreviewFromPosition {
  if (self.options.count) self.previewId=self.options[MAX(0,MIN((NSInteger)self.options.count-1,(NSInteger)round(self.position)))][@"id"];
}
- (void)advanceSettlementAtTime:(CFTimeInterval)now {
  if (!self.settling) return;
  CGFloat t=MIN(1,MAX(0,(now-self.settleStart)/RadiusAppIconSettleDuration));
  CGFloat eased=1-pow(1-t,3);
  self.position=self.settleFrom+(self.settleTarget-self.settleFrom)*eased;
  if (t>=1 || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) { self.position=self.settleTarget; self.rawPosition=self.position; [self stopSettlement]; }
  [self updatePreviewFromPosition]; [self arrange];
}
- (void)settleToIndex:(NSInteger)index animated:(BOOL)animated {
  [self stopSettlement]; [self.wheelEndTimer invalidate]; self.wheelEndTimer=nil; self.trackingGesture=NO;
  if (!self.options.count) return;
  index=MAX(0,MIN((NSInteger)self.options.count-1,index));
  if (!animated || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion || fabs(self.position-index)<0.0001) {
    self.position=self.rawPosition=index; [self updatePreviewFromPosition]; [self arrange]; return;
  }
  self.settling=YES; self.settleFrom=self.position; self.settleTarget=index; self.settleStart=CACurrentMediaTime();
  self.frameTarget=[RadiusAppIconFrameTarget new]; self.frameTarget.owner=self;
  if (@available(macOS 14.0,*)) {
    CADisplayLink* link=[self displayLinkWithTarget:self.frameTarget selector:@selector(tick:)];
    link.preferredFrameRateRange=CAFrameRateRangeMake(60,120,120); [link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes]; self.frameLink=link;
  } else {
    self.frameTimer=[NSTimer timerWithTimeInterval:1.0/120 target:self.frameTarget selector:@selector(tick:) userInfo:nil repeats:YES]; [NSRunLoop.mainRunLoop addTimer:self.frameTimer forMode:NSRunLoopCommonModes];
  }
  [self arrange];
}
- (void)browseIndex:(NSInteger)index animated:(BOOL)animated { [self settleToIndex:index animated:animated]; }
- (void)browse:(NSControl*)sender { [self.window makeFirstResponder:self]; [self browseIndex:sender.tag animated:YES]; }
- (void)choose:(id)sender {
  if (!self.options.count || !self.chooseButton.enabled) return;
  EmitActionPayload(NativeDictionary(self.options[[self previewIndex]][@"actionPayload"]));
}
- (void)keyDown:(NSEvent*)event {
  if (event.keyCode==123 || event.keyCode==124) [self browseIndex:(self.settling ? self.settleTarget : [self previewIndex])+(event.keyCode==124 ? 1 : -1) animated:YES];
  else if (event.keyCode==36 || event.keyCode==49) { if (self.settling) [self settleToIndex:self.settleTarget animated:NO]; [self choose:nil]; } else [super keyDown:event];
}
- (void)beginGesture {
  if (self.settling) [self advanceSettlementAtTime:CACurrentMediaTime()];
  [self stopSettlement]; [self.wheelEndTimer invalidate]; self.wheelEndTimer=nil;
  self.trackingGesture=YES; self.rawPosition=self.position; self.gestureAxis=0;
}
- (void)trackDelta:(CGFloat)delta {
  CGFloat last=MAX(0,(NSInteger)self.options.count-1);
  self.rawPosition=MAX(-0.65,MIN(last+0.65,self.rawPosition-delta/MAX(1,[self iconStride])));
  // Bounded rubber-banding makes the ends feel attached to the gesture.
  if (self.rawPosition<0) self.position=-0.28*(1-exp(self.rawPosition/0.28));
  else if (self.rawPosition>last) self.position=last+0.28*(1-exp(-(self.rawPosition-last)/0.28));
  else self.position=self.rawPosition;
  [self updatePreviewFromPosition]; [self arrange];
}
- (void)endGesture { [self settleToIndex:round(self.position) animated:YES]; }
- (void)scrollWheel:(NSEvent*)event {
  BOOL began=(event.phase & NSEventPhaseBegan) || (event.momentumPhase & NSEventPhaseBegan);
  if (began || !self.trackingGesture) [self beginGesture];
  if (!self.gestureAxis && (event.scrollingDeltaX || event.scrollingDeltaY)) self.gestureAxis=fabs(event.scrollingDeltaX)>fabs(event.scrollingDeltaY) ? 1 : 2;
  CGFloat delta=self.gestureAxis==1 ? event.scrollingDeltaX : event.scrollingDeltaY;
  [self trackDelta:delta*(event.hasPreciseScrollingDeltas ? 1 : 12)];
  if ((event.phase & (NSEventPhaseEnded|NSEventPhaseCancelled)) || (event.momentumPhase & (NSEventPhaseEnded|NSEventPhaseCancelled))) [self endGesture];
  else if (event.phase==NSEventPhaseNone && event.momentumPhase==NSEventPhaseNone) {
    // Wheel devices have no gesture-end event. Apply every delta immediately;
    // this timer only decides when to settle after the wheel stops.
    [self.wheelEndTimer invalidate]; __weak RadiusSettingsAppIconPicker* owner=self;
    self.wheelEndTimer=[NSTimer timerWithTimeInterval:0.12 repeats:NO block:^(NSTimer* timer){ [owner endGesture]; }];
    [NSRunLoop.mainRunLoop addTimer:self.wheelEndTimer forMode:NSRunLoopCommonModes];
  }
}
- (void)trackIconDrag:(NSEvent*)event {
  [self.window makeFirstResponder:self]; NSPoint start=event.locationInWindow, previous=start; BOOL dragged=NO;
  while (YES) {
    NSEvent* next=[self.window nextEventMatchingMask:NSEventMaskLeftMouseDragged|NSEventMaskLeftMouseUp];
    if (!next) break;
    if (next.type==NSEventTypeLeftMouseUp) {
      if (dragged) [self endGesture];
      else for (RadiusSettingsAppIconTile* tile in self.tiles) if (!tile.hidden && NSPointInRect([self convertPoint:start fromView:nil],tile.frame)) { [self browseIndex:tile.tag animated:YES]; break; }
      break;
    }
    if (!dragged && fabs(next.locationInWindow.x-start.x)>3) { [self beginGesture]; dragged=YES; }
    if (dragged) { [self trackDelta:next.locationInWindow.x-previous.x]; previous=next.locationInWindow; }
  }
}
- (void)mouseDown:(NSEvent*)event { [self trackIconDrag:event]; }
- (BOOL)accessibilityPerformIncrement { [self browseIndex:(self.settling ? self.settleTarget : [self previewIndex])+1 animated:YES]; return YES; }
- (BOOL)accessibilityPerformDecrement { [self browseIndex:(self.settling ? self.settleTarget : [self previewIndex])-1 animated:YES]; return YES; }
@end

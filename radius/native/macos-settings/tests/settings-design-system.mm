// Compile the real settings controller in a standalone AppKit test process.
// N-API callbacks remain unset; no user preferences or credentials are read.
#import <AppKit/AppKit.h>
static NSString* capturedSettingsAction;
#define RADIUS_SETTINGS_STUB_ACTION(json) capturedSettingsAction=[json copy]
#import "../src/macos_settings_bridge.mm"

@interface RadiusAppIconMotionProbe : RadiusSettingsAppIconPicker
@property(nonatomic, strong) NSMutableArray<NSDictionary*>* samples;
@end
@implementation RadiusAppIconMotionProbe
- (void)advanceSettlementAtTime:(CFTimeInterval)now {
  BOOL running=self.settling; [super advanceSettlementAtTime:now];
  if (running) [self.samples addObject:@{@"time":@(now),@"position":@(self.position)}];
}
@end

@interface RadiusAppIconScrollEvent : NSEvent
@property(nonatomic) CGFloat testDelta;
@property(nonatomic) NSEventPhase testPhase;
@property(nonatomic) NSEventPhase testMomentum;
@end
@implementation RadiusAppIconScrollEvent
- (CGFloat)scrollingDeltaX { return self.testDelta; }
- (CGFloat)scrollingDeltaY { return 0; }
- (BOOL)hasPreciseScrollingDeltas { return YES; }
- (NSEventPhase)phase { return self.testPhase; }
- (NSEventPhase)momentumPhase { return self.testMomentum; }
@end

static void Check(BOOL condition, NSString* message) {
  if (!condition) {
    NSLog(@"FAIL: %@", message);
    exit(1);
  }
}

static void SaveSettingsArtifact(NSView* view, NSString* path) {
  [view layoutSubtreeIfNeeded];
  NSBitmapImageRep* rep = [view bitmapImageRepForCachingDisplayInRect:view.bounds];
  [view cacheDisplayInRect:view.bounds toBitmapImageRep:rep];
  [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:path atomically:YES];
}

static NSEvent* SettingsNavigationKey(NSWindow* window, NSString* key, NSEventModifierFlags modifiers = NSEventModifierFlagCommand) {
  return [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:modifiers
    timestamp:0 windowNumber:window.windowNumber context:nil characters:key charactersIgnoringModifiers:key
    isARepeat:NO keyCode:[key isEqual:@"["] ? 33 : 30];
}

static NSArray<NSView*>* Descendants(NSView* root) {
  NSMutableArray* views = [NSMutableArray array];
  for (NSView* child in root.subviews) {
    [views addObject:child];
    [views addObjectsFromArray:Descendants(child)];
  }
  return views;
}

static NSTextField* Label(NSView* root, NSString* text) {
  for (NSView* view in Descendants(root)) {
    if ([view isKindOfClass:NSTextField.class] && [[(NSTextField*)view stringValue] isEqual:text]) return (NSTextField*)view;
  }
  return nil;
}

@interface SpaceDropProbe : NSObject
@property(nonatomic,strong) NSPasteboard* draggingPasteboard;
@property(nonatomic,strong) id draggingSource;
@property(nonatomic) NSPoint draggingLocation;
@end
@implementation SpaceDropProbe
@end

static NSUInteger VisibleIconItemCount(NSCollectionView* collection) {
  @autoreleasepool { return collection.visibleItems.count; }
}

@interface VirtualIconPickerProbe : RadiusSettingsSpaceIconPicker
@property(nonatomic) NSUInteger itemRequests;
@property(nonatomic) NSUInteger reusedRequests;
@property(nonatomic,strong) NSHashTable* realizedItems;
@end
@implementation VirtualIconPickerProbe
- (NSCollectionViewItem*)collectionView:(NSCollectionView*)collectionView itemForRepresentedObjectAtIndexPath:(NSIndexPath*)indexPath {
  self.itemRequests++;
  NSCollectionViewItem* item=[super collectionView:collectionView itemForRepresentedObjectAtIndexPath:indexPath];
  if(!self.realizedItems)self.realizedItems=[NSHashTable weakObjectsHashTable];
  if([self.realizedItems containsObject:item])self.reusedRequests++;
  [self.realizedItems addObject:item];return item;
}
@end

@interface MenuActionProbe : NSObject
@property(nonatomic) NSInteger count;
@property(nonatomic, copy) NSString* value;
@end
@implementation MenuActionProbe
- (void)choose:(NSPopUpButton*)sender { self.count++; self.value = sender.selectedItem.title; }
@end

@interface GlassSegmentTestControl : RadiusSettingsSegmentedControl
@property(nonatomic) BOOL testMotionDisabled;
@property(nonatomic) BOOL testUsePresentation;
@property(nonatomic) NSRect testPresentation;
@end
@implementation GlassSegmentTestControl
- (BOOL)allowsSelectionMotion { return !self.testMotionDisabled; }
- (NSRect)visibleSelectionFrame { return self.testUsePresentation ? self.testPresentation : [super visibleSelectionFrame]; }
@end
@interface SegmentActionProbe : NSObject
@property(nonatomic) NSInteger count;
@property(nonatomic) NSInteger selected;
@end
@implementation SegmentActionProbe
- (void)choose:(NSSegmentedControl*)sender { self.count++; self.selected = sender.selectedSegment; }
@end

static void TestSidebarPositionCardClicks(void) {
  NSWindow* window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 320, 140)
                                                 styleMask:NSWindowStyleMaskBorderless
                                                   backing:NSBackingStoreBuffered
                                                     defer:NO];
  SegmentActionProbe* probe = [SegmentActionProbe new];
  RadiusSidebarPositionControl* cards = [RadiusSidebarPositionControl segmentedControlWithLabels:@[ @"Left", @"Right" ]
                                                                                    trackingMode:NSSegmentSwitchTrackingSelectOne
                                                                                          target:probe
                                                                                          action:@selector(choose:)];
  cards.frame = NSMakeRect(32, 20, 240, 90);
  [window.contentView addSubview:cards];
  auto event = [&](NSEventType type, NSPoint point) {
    return [NSEvent mouseEventWithType:type
                              location:[cards convertPoint:point toView:nil]
                         modifierFlags:0
                             timestamp:0
                          windowNumber:window.windowNumber
                               context:nil
                           eventNumber:0
                            clickCount:1
                              pressure:1];
  };
  for (NSInteger side = 0; side < 2; side++) {
    for (CGFloat x : {4., 60., 116.}) {
      for (CGFloat y : {3., 40., 75., 87.}) {
        NSPoint point = NSMakePoint(side * 120 + x, y);
        NSView* receiver = [window.contentView hitTest:[cards convertPoint:point toView:window.contentView.superview]];
        Check(receiver == cards, @"The full sidebar position card receives pointer events");
        cards.selectedSegment = 1 - side;
        NSInteger before = probe.count;
        [receiver mouseDown:event(NSEventTypeLeftMouseDown, point)];
        [receiver mouseUp:event(NSEventTypeLeftMouseUp, point)];
        Check(probe.count == before + 1 && probe.selected == side, @"Each card click dispatches its position once");
      }
    }
  }
  NSInteger before = probe.count;
  [cards mouseDown:event(NSEventTypeLeftMouseDown, NSMakePoint(60, 15))];
  [cards mouseUp:event(NSEventTypeLeftMouseUp, NSMakePoint(180, 15))];
  cards.enabled = NO;
  [cards mouseDown:event(NSEventTypeLeftMouseDown, NSMakePoint(60, 15))];
  [cards mouseUp:event(NSEventTypeLeftMouseUp, NSMakePoint(60, 15))];
  Check(probe.count == before, @"Cancelled and disabled clicks leave the preference alone");
}

// Exercise pointer/focus changes without activating a window or moving the user's pointer.
@interface SidebarHoverTestWindow : NSWindow
@property(nonatomic) BOOL testKeyWindow;
@property(nonatomic) NSPoint testPointer;
@end
@implementation SidebarHoverTestWindow
- (BOOL)isKeyWindow { return self.testKeyWindow; }
- (NSPoint)mouseLocationOutsideOfEventStream { return self.testPointer; }
@end

@interface MenuHoverTestPanel : RadiusSettingsMenuPanel
@property(nonatomic) NSPoint testPointer;
@property(nonatomic) BOOL testKeyWindow;
@property(nonatomic, weak) NSWindow* testParent;
@end
@implementation MenuHoverTestPanel
- (BOOL)isKeyWindow { return self.testKeyWindow; }
- (BOOL)isVisible { return YES; }
- (NSPoint)mouseLocationOutsideOfEventStream { return self.testPointer; }
- (NSWindow*)parentWindow { return self.testParent ?: [super parentWindow]; }
@end

static void TestColorButtonHoverCleanup(void) {
  SidebarHoverTestWindow* window=[[SidebarHoverTestWindow alloc]initWithContentRect:NSMakeRect(0,0,288,500)
    styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  window.releasedWhenClosed=NO;window.testKeyWindow=YES;
  RadiusSettingsColorEditor* editor=[[RadiusSettingsColorEditor alloc]initWithFrame:NSZeroRect];
  [window.contentView addSubview:editor];
  __block NSInteger commits=0;editor.onLookCommit=^(NSDictionary* look){commits++;};
  RadiusSettingsActionButton* add=(id)editor.addButton;
  RadiusSettingsActionButton* remove=(id)editor.removeButton;
  [editor addColor:nil];
  window.testPointer=[add convertPoint:NSMakePoint(13,13) toView:nil];[add updateTrackingAreas];
  Check(add.hovered,@"Add color hovers before reaching its limit");
  // AppKit can deliver the exit before updating the window's cached pointer,
  // particularly after a button's modal tracking loop or popup resize.
  NSEvent* exit=[NSEvent enterExitEventWithType:NSEventTypeMouseExited location:NSMakePoint(-100,-100)
    modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:NULL];
  [add.hoverTracker mouseExited:exit];
  Check(!add.hovered,@"A tracking-area exit clears hover even while window pointer coordinates are stale");
  [add.hoverTracker refresh];
  [add mouseExited:exit];
  Check(!add.hovered,@"A forwarded button exit also clears stale hover");
  [add.hoverTracker refresh];
  [add highlight:YES];[add performClick:nil];
  Check(!add.enabled && !add.hovered && !add.highlighted,@"Reaching three colors clears hover and press without an exit event");
  [remove performClick:nil];
  Check(add.enabled && add.hovered,@"Re-enabling reconciles a pointer still over the button");
  window.testPointer=[remove convertPoint:NSMakePoint(13,13) toView:nil];[remove updateTrackingAreas];
  [add.hoverTracker refresh];
  Check(remove.hovered && !add.hovered,@"Moving to minus leaves only minus hovered");
  [remove highlight:YES];[remove performClick:nil];
  Check(!remove.enabled && !remove.hovered && !remove.highlighted,@"Reaching one color clears minus hover and press");
  Check(commits==4,@"Hover cleanup preserves exactly one commit per color action");
  window.testPointer=NSMakePoint(-100,-100);[add performClick:nil];
  Check(remove.enabled && !remove.hovered,@"Re-enabling outside the pointer does not restore stale hover");
  Check(add.state==NSControlStateValueOff && remove.state==NSControlStateValueOff,@"Color actions must not latch the selected fill after clicking");
  [editor removeFromSuperview];[window close];
}

static void TestColorButtonRetainedPixels(void) {
  for(NSString* appearance in @[NSAppearanceNameAqua,NSAppearanceNameDarkAqua]) {
    RadiusSettingsColorEditor* editor=[[RadiusSettingsColorEditor alloc]initWithFrame:NSZeroRect];
    editor.appearance=[NSAppearance appearanceNamed:appearance];
    for(RadiusSettingsActionButton* button in @[editor.addButton,editor.removeButton]) {
      button.enabled=YES;
      NSBitmapImageRep* bitmap=[[NSBitmapImageRep alloc]initWithBitmapDataPlanes:nil pixelsWide:26 pixelsHigh:26
        bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
      NSGraphicsContext* context=[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
      [NSGraphicsContext saveGraphicsState];NSGraphicsContext.currentContext=context;
      [button.effectiveAppearance performAsCurrentDrawingAppearance:^{
        // Reuse the backing store, as a layer-backed control does on repaint.
        for(NSInteger cycle=0;cycle<4;cycle++) {
          button.hovered=YES;[button highlight:YES];[button drawRect:button.bounds];
          Check([bitmap colorAtX:5 y:13].alphaComponent>0.05,@"Color action paints its pressed background");
          [button highlight:NO];button.hovered=NO;button.state=NSControlStateValueOff;
          [button drawRect:button.bounds];
          Check([bitmap colorAtX:5 y:13].alphaComponent==0,@"Idle repaint erases the previous color-action background pixels");
          button.hovered=YES;[button drawRect:button.bounds];button.enabled=NO;[button drawRect:button.bounds];
          Check([bitmap colorAtX:5 y:13].alphaComponent==0,@"Disabling a color action erases the previous hover pixels");
          button.enabled=YES;
        }
      }];
      [NSGraphicsContext restoreGraphicsState];
    }
  }
}

static NSEvent* TexturePointer(RadiusSettingsTextureSlider* slider, NSEventType type, CGFloat x) {
  return [NSEvent mouseEventWithType:type location:[slider convertPoint:NSMakePoint(x,15) toView:nil]
    modifierFlags:0 timestamp:0 windowNumber:slider.window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
}

static void TestTextureSliderInteraction(void) {
  NSWindow* window=[[NSWindow alloc]initWithContentRect:NSMakeRect(0,0,288,398)
    styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
  window.releasedWhenClosed=NO;
  RadiusSettingsColorEditor* editor=[[RadiusSettingsColorEditor alloc]initWithFrame:NSZeroRect];window.contentView=editor;
  Check(editor.addButton.superview==editor.colorActions && editor.removeButton.superview==editor.colorActions,@"Plus and minus belong to their own section");
  Check(NSMaxY(editor.field.frame)<=NSMinY(editor.colorActions.frame),@"Color actions do not overlap the dot field");
  Check(NSContainsRect(editor.colorActions.bounds,editor.addButton.frame) && NSContainsRect(editor.colorActions.bounds,editor.removeButton.frame),@"Both color action hit areas stay in the footer");
  Check(fabs(NSMidX(NSUnionRect(editor.addButton.frame,editor.removeButton.frame))-NSMidX(editor.colorActions.bounds))<0.01,@"Color actions are centered as a pair");
  Check([editor.glassSlider.valueLabel hitTest:NSZeroPoint]==nil,@"Value bubbles never intercept palette or slider input");
  __block NSInteger previews=0,lookCommits=0;__block NSDictionary* lastLook=nil;
  editor.onLookPreview=^(NSDictionary* look){previews++;lastLook=look;};
  editor.onLookCommit=^(NSDictionary* look){lookCommits++;lastLook=look;};
  [editor.glassSlider mouseDown:TexturePointer(editor.glassSlider,NSEventTypeLeftMouseDown,12+0.34*editor.glassSlider.trackWidth)];
  Check(previews==1 && lookCommits==0 && fabs([lastLook[@"transparency"]doubleValue]-0.34)<0.001,@"Real editor receives live transparency previews");
  [editor.glassSlider mouseUp:TexturePointer(editor.glassSlider,NSEventTypeLeftMouseUp,editor.glassSlider.thumbX)];
  Check(lookCommits==1 && ![lastLook[@"glass"]boolValue],@"Pointer release persists transparency exactly once");
  [window makeFirstResponder:nil];

  RadiusSettingsTextureSlider* slider=[[RadiusSettingsTextureSlider alloc]initWithFrame:editor.glassSlider.frame];
  [editor addSubview:slider];slider.valueLabel=editor.glassSlider.valueLabel;
  __block NSInteger commits=0;slider.onCommit=^{commits++;};
  slider.doubleValue=0.34;
  CGFloat selected=0.34*slider.trackWidth;
  Check(fabs([slider waveOffsetAtX:10])>1,@"Selected transparency has a visible squiggle");
  Check([slider waveOffsetAtX:selected]==0 && [slider waveOffsetAtX:selected+10]==0,@"Wave becomes a straight line at and after the thumb");
  Check(fabs([slider waveOffsetAtX:selected-0.01]-sin((selected-0.01)/7.5)*4.5)<0.001,@"Wave retains its amplitude right up to the thumb, without a moving taper");
  slider.doubleValue=0;Check([slider waveOffsetAtX:0]==0,@"Zero transparency has no selected wave");
  slider.doubleValue=0.34;[slider updateValueLabel];
  Check([slider.accessibilityValue doubleValue]==0.34 && [slider.valueLabel.stringValue isEqual:@"Transparency 34%"],@"Tooltip and accessibility reflect loaded values");
  NSEvent* hover=[NSEvent enterExitEventWithType:NSEventTypeMouseEntered location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:nullptr];
  [slider mouseEntered:hover];Check(!slider.valueLabel.hidden,@"Hover reveals the value");
  [slider mouseExited:hover];Check(slider.valueLabel.hidden,@"Leaving an unfocused slider hides the value");
  CGFloat fixedPeak=[slider waveOffsetAtX:10];
  Check([slider waveOffsetAtX:100]==0,@"Unrevealed wave remains hidden");
  [slider mouseDown:TexturePointer(slider,NSEventTypeLeftMouseDown,slider.thumbX)];
  [slider mouseDragged:TexturePointer(slider,NSEventTypeLeftMouseDragged,12+0.68*slider.trackWidth)];
  Check(slider.dragging && fabs(slider.doubleValue-0.68)<0.001 && commits==0,@"Dragging previews immediately without committing");
  Check([slider waveOffsetAtX:10]==fixedPeak,@"Dragging preserves the position and height of existing peaks");
  Check(fabs([slider waveOffsetAtX:100]-sin(100/7.5)*4.5)<0.001,@"Dragging right reveals more of the fixed wave");
  Check(NSContainsRect(editor.bounds,slider.valueLabel.frame),@"Value tooltip stays inside the picker");
  [slider mouseUp:TexturePointer(slider,NSEventTypeLeftMouseUp,slider.thumbX)];
  Check(!slider.dragging && commits==1 && [slider waveOffsetAtX:10]==fixedPeak,@"Release commits once without shifting the wave");
  [slider mouseDown:TexturePointer(slider,NSEventTypeLeftMouseDown,slider.thumbX)];
  Check([slider waveOffsetAtX:10]==fixedPeak,@"Re-grabbing leaves the wave stationary");
  [slider mouseUp:TexturePointer(slider,NSEventTypeLeftMouseUp,slider.thumbX)];
  [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:RadiusInteractionDuration+0.05]];
  Check([slider waveOffsetAtX:10]==fixedPeak && fabs(slider.doubleValue-0.68)<0.001,@"There is no trailing motion after release");

  [slider mouseDown:TexturePointer(slider,NSEventTypeLeftMouseDown,80)];
  [slider mouseDragged:TexturePointer(slider,NSEventTypeLeftMouseDragged,12+0.34*slider.trackWidth)];
  Check([slider waveOffsetAtX:10]==fixedPeak && [slider waveOffsetAtX:100]==0,@"Dragging left hides the wave without translating or shrinking it");
  for(CGFloat x=0;x<slider.doubleValue*slider.trackWidth;x+=1){
    Check(fabs([slider waveOffsetAtX:x]-sin(x/7.5)*4.5)<0.001,@"Every revealed sample uses the same stationary waveform");
  }
  [slider mouseUp:TexturePointer(slider,NSEventTypeLeftMouseUp,slider.thumbX)];
  [slider mouseDown:TexturePointer(slider,NSEventTypeLeftMouseDown,500)];
  Check(slider.glass && slider.doubleValue==1,@"Dragging right retains the distinct Glass endpoint");
  [slider mouseUp:TexturePointer(slider,NSEventTypeLeftMouseUp,500)];
  [slider accessibilityPerformDecrement];Check(!slider.glass && slider.doubleValue==1,@"Keyboard and VoiceOver leave Glass at 100 percent");
  [slider accessibilityPerformIncrement];Check(slider.glass,@"Keyboard and VoiceOver can reenter Glass");
  [slider mouseDown:TexturePointer(slider,NSEventTypeLeftMouseDown,-100)];
  Check(!slider.glass && slider.doubleValue==0,@"Dragging outside the left edge clamps to zero");
  [slider mouseUp:TexturePointer(slider,NSEventTypeLeftMouseUp,-100)];

  RadiusSettingsTextureSlider* grain=editor.grainSlider;
  grain.doubleValue=0.2;CGFloat unselected=[grain grainOpacityAtX:100];
  Check([grain grainOpacityAtX:10]>unselected,@"Grain speckles distinguish the selected and unselected regions");
  grain.doubleValue=0.8;Check([grain grainOpacityAtX:100]>unselected,@"Grain selection follows the thumb");
  [grain mouseDown:TexturePointer(grain,NSEventTypeLeftMouseDown,500)];
  Check(!grain.glass && grain.doubleValue==1,@"Grain uses the full track without a Glass endpoint");
  [grain mouseUp:TexturePointer(grain,NSEventTypeLeftMouseUp,500)];
  [slider mouseDown:TexturePointer(slider,NSEventTypeLeftMouseDown,100)];
  [slider mouseUp:TexturePointer(slider,NSEventTypeLeftMouseUp,100)];
  [slider removeFromSuperview];
  Check(!slider.dragging && slider.valueLabel.hidden,@"Detaching the picker immediately clears dragging and tooltip");
  [window close];
}

static void TestColorEditorResizing(NSString* artifacts) {
  NSScreen* testScreen=nil;
  if(artifacts && getenv("CODEX_VIRTUAL_DISPLAY_ID")) {
    unsigned int displayId=(unsigned int)strtoul(getenv("CODEX_VIRTUAL_DISPLAY_ID"),nullptr,10);
    for(NSScreen* candidate in NSScreen.screens)if([candidate.deviceDescription[@"NSScreenNumber"]unsignedIntValue]==displayId)testScreen=candidate;
    Check(testScreen!=nil,@"Color popup capture requires the leased display");
  }
  for (NSNumber* dark in @[@NO,@YES]) {
    RadiusSettingsColorEditor* editor=[[RadiusSettingsColorEditor alloc]initWithFrame:NSZeroRect];
    if(artifacts){NSMutableDictionary* look=[RadiusDefaultLook(@"#EBC8D0") mutableCopy];look[@"glass"]=@NO;look[@"transparency"]=@0.34;look[@"grain"]=@0.2;[editor configureLook:look];editor.glassSlider.hovered=YES;[editor.glassSlider updateValueLabel];}
    RadiusSettingsPopover* popover=[RadiusSettingsPopover new];
    NSViewController* controller=[NSViewController new];controller.view=editor;
    popover.contentViewController=controller;popover.contentSize=editor.frame.size;
    RadiusSettingsPopoverWindow* panel=[[RadiusSettingsPopoverWindow alloc]initWithContentRect:NSMakeRect(0,0,288,editor.frame.size.height)
      styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    panel.releasedWhenClosed=NO;panel.appearance=[NSAppearance appearanceNamed:dark.boolValue?NSAppearanceNameDarkAqua:NSAppearanceNameAqua];
    NSView* surface=RadiusSettingsPopupMaterial(NSMakeRect(0,0,288,editor.frame.size.height));
    editor.frame=surface.bounds;editor.autoresizingMask=NSViewWidthSizable|NSViewHeightSizable;
    [surface addSubview:editor];panel.contentView=surface;popover.panel=panel;
    if(testScreen) {
      [panel setFrameOrigin:NSMakePoint(NSMinX(testScreen.frame)+40,NSMinY(testScreen.frame)+200)];
      Check(NSContainsRect(testScreen.frame,panel.frame),@"Color popup stays on the leased display");
      [panel orderFront:nil];
    }
    __weak RadiusSettingsPopover* weakPopover=popover;
    editor.onSizeChange=^(NSSize size){weakPopover.contentSize=size;};
    __block NSInteger commits=0;editor.onLookCommit=^(NSDictionary* look){commits++;};
    for (NSInteger cycle=0;cycle<4;cycle++) {
      for (NSNumber* adding in @[@YES,@YES,@NO,@NO]) {
        if(adding.boolValue)[editor.addButton performClick:nil];else[editor.removeButton performClick:nil];
        [surface layoutSubtreeIfNeeded];
        Check(NSEqualRects(editor.frame,surface.bounds),[NSString stringWithFormat:@"Color editor must fill popup after +/-: %@ vs %@",NSStringFromRect(editor.frame),NSStringFromRect(surface.bounds)]);
        Check(editor.field.superview.frame.origin.y==12,@"Color field stays at the top inset");
        Check(editor.appearancePicker.frame.origin.y==14,@"Appearance picker does not drift after resize");
        Check(NSMaxY(editor.footer.frame)==editor.bounds.size.height,@"Color footer stays inside the popup");
        Check(editor.frame.size.height==(editor.field.colors.count>1?462:398),@"Popup height follows visible settings rows once");
        Check(testScreen?NSContainsRect(testScreen.frame,panel.frame):!panel.visible,@"Resize test stays off the user's display");
        if(artifacts && cycle==0) {
          NSString* path=[artifacts stringByAppendingPathComponent:[NSString stringWithFormat:@"color-%@-%lu.png",dark.boolValue?@"dark":@"light",(unsigned long)editor.field.colors.count]];
          if(testScreen) {
            [panel displayIfNeeded];[CATransaction flush];
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
            NSTask* capture=[NSTask new];capture.launchPath=@"/usr/sbin/screencapture";
            capture.arguments=@[@"-x",@"-o",@"-l",[NSString stringWithFormat:@"%ld",(long)panel.windowNumber],path];
            [capture launch];[capture waitUntilExit];Check(capture.terminationStatus==0,@"Color popup capture succeeded");
          } else SaveSettingsArtifact(surface,path);
        }
      }
    }
    Check(commits==16,@"Each color button click commits once");
    [popover performClose:nil];
  }
}

static BOOL SettingsTestReducedMotion = NO;
static BOOL SettingsTestReduceMotion(id, SEL) { return SettingsTestReducedMotion; }

static void TestSwitchAcknowledgements() {
  PreferencesWindowController* controller = [[PreferencesWindowController alloc] init];
  controller.selectedPaneId = @"general";
  NSMutableDictionary* row = [@{@"id":@"keep-awake", @"label":@"Keep Mac Awake", @"kind":@"checkbox",
    @"checkboxValue":@NO, @"actionPayload":@{@"type":@"update-preference", @"key":@"keepMacAwake", @"value":@YES}} mutableCopy];
  NSMutableDictionary* pane = [@{@"id":@"general", @"kind":@"rows", @"rows":@[row]} mutableCopy];
  NSDictionary* snapshot = @{@"selectedPaneId":@"general", @"panes":@{@"general":pane},
    @"toolbarItems":@[@{@"id":@"general", @"label":@"General", @"paneId":@"general", @"icon":@"gearshape"}]};
  controller.snapshot = ParseSnapshotJson(JsonString(snapshot));
  [controller rebuildToolbar];
  [controller rebuildPaneContent];
  NSSwitch* control = nil;
  for (NSView* view in Descendants(controller.paneContainer)) if ([view isKindOfClass:NSSwitch.class]) control = (NSSwitch*)view;
  Check(control != nil, @"Toggle fixture renders the real NSSwitch");
  for (NSNumber* value in @[@YES, @NO, @YES, @NO]) {
    control.state = value.boolValue ? NSControlStateValueOn : NSControlStateValueOff;
    [controller performNativeCheckboxAction:control];
    Check([ParseSnapshotJson(capturedSettingsAction)[@"value"] isEqual:value], @"Each rapid toggle emits its live value without waiting for a snapshot");
  }
  control.state = NSControlStateValueOn;
  row[@"checkboxValue"] = @YES;
  row[@"actionPayload"] = @{@"type":@"update-preference", @"key":@"keepMacAwake", @"value":@NO};
  Check([controller updateWithSnapshotJson:JsonString(snapshot)], @"Preference acknowledgement succeeds");
  Check([Descendants(controller.paneContainer) containsObject:control], @"Value acknowledgement retains the actual switch and native interaction state");
  Check(control.state == NSControlStateValueOn, @"Acknowledgement retains the committed value");
  Check([objc_getAssociatedObject(control, kActionPayloadKey) isEqual:row[@"actionPayload"]], @"Retained control receives the new action contract");
  row[@"enabled"] = @NO;
  [controller updateWithSnapshotJson:JsonString(snapshot)];
  Check(![Descendants(controller.paneContainer) containsObject:control], @"Availability changes still rebuild the row");
  for (NSDictionary* action in @[@{@"type":@"set-update-channel", @"channel":@"nightly"},
    @{@"type":@"browser-sync", @"operation":@"category", @"category":@"tabs", @"enabled":@YES}]) {
    objc_setAssociatedObject(control, kActionPayloadKey, action, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    for (NSNumber* value in @[@YES, @NO]) {
      control.state = value.boolValue ? NSControlStateValueOn : NSControlStateValueOff;
      [controller performNativeCheckboxAction:control];
      NSDictionary* emitted = ParseSnapshotJson(capturedSettingsAction);
      if (action[@"channel"]) Check([emitted[@"channel"] isEqual:value.boolValue ? @"nightly" : @"stable"], @"Channel switches use the live state");
      else Check([emitted[@"enabled"] isEqual:value], @"Sync switches use the live state");
    }
  }
  [controller.window close];
}

static void TestPrivacySwitchAvailability() {
  PreferencesWindowController* controller = [[PreferencesWindowController alloc] init];
  controller.selectedPaneId = @"privacy";
  NSMutableDictionary* master = [@{@"id":@"enable-content-blocking",@"label":@"Content blocking",@"kind":@"checkbox",@"checkboxValue":@NO,
    @"actionPayload":@{@"type":@"update-content-blocking-preference",@"key":@"enabled",@"value":@YES}} mutableCopy];
  NSMutableArray* rows = [NSMutableArray arrayWithObject:master];
  for (NSString* id in @[@"block-ads",@"block-trackers",@"block-cookie-banners"]) [rows addObject:@{
    @"id":id,@"label":id,@"kind":@"checkbox",@"checkboxValue":@YES,@"actionPayload":@{@"type":@"noop"}}];
  NSDictionary* pane=@{@"id":@"privacy",@"kind":@"rows",@"rows":rows};
  NSDictionary* snapshot=@{@"selectedPaneId":@"privacy",@"panes":@{@"privacy":pane},
    @"toolbarItems":@[@{@"id":@"privacy",@"label":@"Privacy",@"paneId":@"privacy",@"icon":@"hand.raised"}]};
  controller.snapshot=ParseSnapshotJson(JsonString(snapshot));
  [controller rebuildToolbar]; [controller rebuildPaneContent];
  for (NSNumber* enabled in @[@NO,@YES,@NO]) {
    master[@"checkboxValue"]=enabled;
    [controller updateWithSnapshotJson:JsonString(snapshot)];
    NSUInteger childCount=0;
    for (NSView* view in Descendants(controller.paneContainer)) if ([view isKindOfClass:NSSwitch.class] &&
      ![view.identifier isEqual:@"privacy:enable-content-blocking"]) {
      childCount++;
      Check(((NSSwitch*)view).enabled==enabled.boolValue,@"Privacy child availability follows Content blocking in both directions");
    }
    Check(childCount==3,@"Privacy regression checks all three child switches");
  }
  [controller.window close];
}

int main(int argc, char** argv) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    // Process-local accessibility fixture only; never change the user's setting.
    Method reduceMotion = class_getInstanceMethod(NSWorkspace.class, @selector(accessibilityDisplayShouldReduceMotion));
    IMP originalReduceMotion = method_setImplementation(reduceMotion, (IMP)SettingsTestReduceMotion);
    for (NSNumber* reduced in @[@NO, @YES]) {
      SettingsTestReducedMotion = reduced.boolValue;
      TestSwitchAcknowledgements();
      TestPrivacySwitchAvailability();
    }
    method_setImplementation(reduceMotion, originalReduceMotion);
    if (argc > 1 && strcmp(argv[1], "--switches-only") == 0) { NSLog(@"PASS: Settings switch dispatch and acknowledgements"); return 0; }
    TestSidebarPositionCardClicks();
    TestColorButtonHoverCleanup();
    TestColorButtonRetainedPixels();
    TestTextureSliderInteraction();
    NSString* colorArtifacts=argc>2 && strcmp(argv[1],"--color-layout")==0?[NSString stringWithUTF8String:argv[2]]:nil;
    if(colorArtifacts)[NSFileManager.defaultManager createDirectoryAtPath:colorArtifacts withIntermediateDirectories:YES attributes:nil error:nil];
    TestColorEditorResizing(colorArtifacts);
    if(argc>1 && strcmp(argv[1],"--color-layout")==0){NSLog(@"PASS: color popup resize");return 0;}
    SidebarHoverTestWindow* hoverWindow = [[SidebarHoverTestWindow alloc]
      initWithContentRect:NSMakeRect(0, 0, 200, 100) styleMask:NSWindowStyleMaskBorderless
      backing:NSBackingStoreBuffered defer:NO];
    RadiusSettingsSidebarRowView* hoverRow = [[RadiusSettingsSidebarRowView alloc] initWithFrame:NSMakeRect(0, 0, 180, 40)];
    hoverRow.topInset = 12;
    [hoverWindow.contentView addSubview:hoverRow];
    hoverWindow.testKeyWindow = YES;
    hoverWindow.testPointer = [hoverRow convertPoint:NSMakePoint(80, 25) toView:nil];
    [hoverRow updateTrackingAreas];
    Check(hoverRow.hovered, @"Settings rows detect a pointer already inside after layout");
    Check(hoverRow.hoverTrackingArea.rect.origin.y == 13, @"Section spacing is excluded from the hover target");
    NSEvent* exitEvent = [NSEvent enterExitEventWithType:NSEventTypeMouseExited location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:hoverWindow.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:NULL];
    [hoverRow mouseExited:exitEvent];
    Check(!hoverRow.hovered, @"Leaving a settings item clears its hover");
    NSEvent* enterEvent = [NSEvent enterExitEventWithType:NSEventTypeMouseEntered location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:hoverWindow.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:NULL];
    [hoverRow mouseEntered:enterEvent];
    Check(hoverRow.hovered, @"Unselected settings items respond to pointer entry");
    hoverWindow.testPointer = [hoverRow convertPoint:NSMakePoint(80, 5) toView:nil];
    [hoverRow updateTrackingAreas];
    Check(!hoverRow.hovered, @"Section spacing does not highlight a settings item");
    hoverWindow.testPointer = [hoverRow convertPoint:NSMakePoint(80, 25) toView:nil];
    [hoverRow mouseEntered:enterEvent];
    hoverWindow.testKeyWindow = NO;
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidResignKeyNotification object:hoverWindow];
    Check(!hoverRow.hovered, @"Losing window focus clears hover without a mouse-exit event");
    hoverWindow.testKeyWindow = YES;
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidBecomeKeyNotification object:hoverWindow];
    Check(hoverRow.hovered, @"Returning focus reconciles the current pointer");
    hoverRow.hidden = YES;
    Check(!hoverRow.hovered, @"Hidden settings items cannot remain hovered");
    hoverRow.hidden = NO;
    [hoverRow removeFromSuperview];
    Check(!hoverRow.hovered, @"Removing a settings row clears hover before reuse");
    // Scroll real AppKit geometry under a fixed pointer; no mouseExited event.
    RadiusSettingsOverlayScrollView* hoverScroll = [[RadiusSettingsOverlayScrollView alloc] initWithFrame:NSMakeRect(0,0,200,80)];
    FlippedView* hoverDocument = [[FlippedView alloc] initWithFrame:NSMakeRect(0,0,200,400)];
    hoverScroll.documentView = hoverDocument; [hoverWindow.contentView addSubview:hoverScroll];
    RadiusSettingsActionButton* firstHoverRow = [[RadiusSettingsActionButton alloc] initWithFrame:NSMakeRect(0,0,200,40)];
    RadiusSettingsActionButton* secondHoverRow = [[RadiusSettingsActionButton alloc] initWithFrame:NSMakeRect(0,40,200,40)];
    ShortcutRecorderControl* firstHoverKey = [[ShortcutRecorderControl alloc] initWithFrame:NSMakeRect(120,8,70,24)];
    ShortcutRecorderControl* secondHoverKey = [[ShortcutRecorderControl alloc] initWithFrame:NSMakeRect(120,48,70,24)];
    for (NSView* view in @[firstHoverRow,secondHoverRow,firstHoverKey,secondHoverKey]) [hoverDocument addSubview:view];
    hoverWindow.testPointer = [firstHoverKey convertPoint:NSMakePoint(20,12) toView:nil];
    for (NSView* view in @[firstHoverRow,secondHoverRow,firstHoverKey,secondHoverKey]) [view updateTrackingAreas];
    Check(firstHoverRow.hovered && firstHoverKey.hoveringShortcut && !secondHoverRow.hovered && !secondHoverKey.hoveringShortcut,@"Only the shortcut beneath the pointer is hovered");
    firstHoverRow.state = NSControlStateValueOn;
    for (NSInteger pass=0;pass<10;pass++) {
      [hoverScroll.contentView scrollToPoint:NSMakePoint(0,40)];
      Check(!firstHoverRow.hovered && !firstHoverKey.hoveringShortcut && secondHoverRow.hovered && secondHoverKey.hoveringShortcut,@"Scrolling transfers hover to the newly visible shortcut without exit events");
      Check(firstHoverRow.state == NSControlStateValueOn,@"Scrolling clears hover without changing keyboard selection");
      [hoverScroll.contentView scrollToPoint:NSZeroPoint];
      Check(firstHoverRow.hovered && firstHoverKey.hoveringShortcut && !secondHoverRow.hovered && !secondHoverKey.hoveringShortcut,@"Reverse scrolling never leaves a second shortcut hovered");
    }
    hoverWindow.testPointer = [firstHoverKey convertPoint:NSMakePoint(20,-5) toView:nil];
    [firstHoverKey updateTrackingAreas];
    Check(!firstHoverKey.hoveringShortcut,@"Rebuilding a keycap tracking area reconciles pointer position");
    hoverWindow.testKeyWindow = NO;
    [NSNotificationCenter.defaultCenter postNotificationName:NSWindowDidResignKeyNotification object:hoverWindow];
    Check(!firstHoverRow.hovered && !secondHoverRow.hovered && !firstHoverKey.hoveringShortcut && !secondHoverKey.hoveringShortcut,@"Inactive windows clear shortcut hover");
    [hoverScroll removeFromSuperview];
    // Inspect Core Animation's actual from/to values without opening a window.
    NSView* segmentHost = [[NSView alloc] initWithFrame:NSMakeRect(0,0,300,100)];
    SegmentActionProbe* segmentProbe = [[SegmentActionProbe alloc] init];
    GlassSegmentTestControl* glass = [GlassSegmentTestControl segmentedControlWithLabels:@[@"System",@"Light",@"Dark"] trackingMode:NSSegmentSwitchTrackingSelectOne target:segmentProbe action:@selector(choose:)];
    glass.frame = NSMakeRect(20,20,224,32); glass.identifier = @"test:theme"; glass.selectedSegment = 0;
    [segmentHost addSubview:glass];
    Check(glass.selectionGlass != nil && glass.selectionGlass.superview == segmentHost,@"Selection has a persistent decorative glass surface");
    if (@available(macOS 26.0,*)) Check(glass.selectionGlass.usesNativeGlass,@"Selected lens uses native Liquid Glass");
    Check(!glass.selectionGlass.layer.animationKeys.count,@"Initial segmented selection does not animate from another option");
    NSRect firstLens = glass.selectionGlass.frame;
    glass.selectedSegment = 1;
    [glass sendAction:glass.action to:glass.target];
    CABasicAnimation* movement = (CABasicAnimation*)[glass.selectionGlass.layer animationForKey:@"settings.selection.position"];
    Check(movement && fabs(movement.duration-RadiusSettingsSelectionDuration)<0.001,@"Segment changes use the approved measured selector duration");
    Check([glass.selectionGlass.layer animationForKey:@"settings.selection.contour"]==nil,@"The moving lens does not add a width pulse absent from the reference");
    // Independent center positions measured from the recorded System→Light
    // transition. Fractions are normalized to the measured 200ms travel.
    const CGFloat reference[][2]={{0.0915,0.182},{0.2415,0.486},{0.35,0.703},{0.4335,0.815},{0.5415,0.899},{0.6335,0.948},{0.7335,0.969},{0.8335,0.997},{0.925,1}};
    for (const auto& sample : reference) Check(fabs(RadiusSettingsSelectionProgress(sample[0])-sample[1])<0.012,@"Translation follows the recorded reference within one point at the measured width");
    Check(segmentProbe.count == 1 && segmentProbe.selected == 1,@"The action dispatches immediately while the lens is moving");
    Check(glass.selectionGlass.frame.origin.x > firstLens.origin.x,@"Glass model geometry commits the chosen destination immediately");
    NSRect middle = firstLens; middle.origin.x += 25;
    glass.testUsePresentation = YES; glass.testPresentation = middle;
    glass.selectedSegment = 2;
    movement = (CABasicAnimation*)[glass.selectionGlass.layer animationForKey:@"settings.selection.position"];
    CGFloat expectedX = middle.origin.x+middle.size.width*glass.selectionGlass.layer.anchorPoint.x;
    Check(fabs([movement.fromValue pointValue].x-expectedX)<0.01,@"Rapid selection retargets from the visible presentation, not the previous target");
    NSMutableDictionary* motion = [NSMutableDictionary dictionary]; RadiusSettingsCaptureSegmentMotion(segmentHost,motion);
    GlassSegmentTestControl* restored = [GlassSegmentTestControl segmentedControlWithLabels:@[@"System",@"Light",@"Dark"] trackingMode:NSSegmentSwitchTrackingSelectOne target:nil action:nil];
    restored.frame = glass.frame; restored.identifier = glass.identifier; restored.selectedSegment = 2;
    NSView* rebuiltHost = [[NSView alloc] initWithFrame:segmentHost.frame]; [rebuiltHost addSubview:restored];
    RadiusSettingsRestoreSegmentMotion(rebuiltHost,motion);
    movement = (CABasicAnimation*)[restored.selectionGlass.layer animationForKey:@"settings.selection.position"];
    Check(movement && movement.duration <= RadiusSettingsSelectionDuration+0.000001 && restored.selectionDeadline <= glass.selectionDeadline+0.002,@"Snapshot rebuild preserves the remaining movement without extending its deadline");
    Check(fabs(restored.selectionStartTime-glass.selectionStartTime)<0.000001 && NSEqualRects(restored.selectionStartFrame,glass.selectionStartFrame),@"Snapshot rebuild preserves the original curve phase and origin, not a restarted easing");
    restored.testMotionDisabled = YES; restored.selectedSegment = 0;
    Check(!restored.selectionGlass.layer.animationKeys.count && restored.selectionDeadline == 0,@"Reduced Motion settles the selected glass immediately");
    restored.testMotionDisabled = NO; restored.selectedSegment = 1; restored.hidden = YES;
    Check(restored.selectionGlass.hidden && !restored.selectionGlass.layer.animationKeys.count,@"Hiding controls clears animation and hides their decorative lens");
    RadiusSettingsGlassBackdrop* oldLens = restored.selectionGlass;
    [restored removeFromSuperview]; Check(oldLens.superview == nil,@"Removing a control removes its sibling lens");
    // A real AI preference acknowledgement must retain the live lens, not just
    // recreate a different glass view at the same interpolated coordinates.
    PreferencesWindowController* queueController = [[PreferencesWindowController alloc] init];
    NSMutableDictionary* queueRow = [@{@"id":@"enter-during-turn",@"label":@"Follow-up behavior",@"value":@"Queue",
      @"segmentOptions":@[@{@"label":@"Queue",@"selected":@YES,@"actionPayload":@{@"type":@"update-preference",@"key":@"enterDuringTurn",@"value":@"queue"}},
                          @{@"label":@"Steer",@"selected":@NO,@"actionPayload":@{@"type":@"update-preference",@"key":@"enterDuringTurn",@"value":@"steer"}}]} mutableCopy];
    NSMutableDictionary* queuePane = [@{@"id":@"chat",@"kind":@"chat",@"title":@"AI",@"rows":@[queueRow]} mutableCopy];
    NSMutableDictionary* queueSnapshot = [@{@"selectedPaneId":@"chat",@"panes":@{@"chat":queuePane}} mutableCopy];
    queueController.snapshot = ParseSnapshotJson([[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:queueSnapshot options:0 error:nil] encoding:NSUTF8StringEncoding]); queueController.selectedPaneId = @"chat";
    [queueController rebuildPaneContent];
    NSMutableDictionary* queueControls = [NSMutableDictionary dictionary];
    RadiusSettingsCollectSegmentControls(queueController.paneContainer,queueControls);
    RadiusSettingsSegmentedControl* queueControl = queueControls[@"chat:enter-during-turn"];
    Check(queueControl != nil,@"Queue/Steer renders as a native segmented preference");
    RadiusSettingsGlassBackdrop* queueLens = queueControl.selectionGlass;
    NSRect queueStart = queueLens.frame;
    queueControl.selectedSegment = 1;
    [queueControl placeSelectionFrom:queueStart to:queueLens.frame duration:RadiusSettingsSelectionDuration];
    CFTimeInterval queueDeadline = queueControl.selectionDeadline;
    NSMutableArray* queueOptions = [NSMutableArray array];
    for (NSDictionary* option in queueRow[@"segmentOptions"]) {
      NSMutableDictionary* copy = [option mutableCopy]; copy[@"selected"] = @([copy[@"label"] isEqual:@"Steer"]); [queueOptions addObject:copy];
    }
    queueRow[@"segmentOptions"] = queueOptions; queueRow[@"value"] = @"Steer";
    Check([queueController updateWithSnapshotJson:[[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:queueSnapshot options:0 error:nil] encoding:NSUTF8StringEncoding]],@"Queue/Steer preference acknowledgement succeeds");
    [queueControls removeAllObjects]; RadiusSettingsCollectSegmentControls(queueController.paneContainer,queueControls);
    Check(queueControls[@"chat:enter-during-turn"] == queueControl && queueControl.selectionGlass == queueLens,@"Preference acknowledgement preserves the actual control and glass surface");
    Check(queueControl.selectionDeadline == queueDeadline && queueControl.selectionGlass.layer.animationKeys.count > 0,@"Acknowledgement does not restart or erase the lens animation");
    queueRow[@"description"] = @"Updated help";
    [queueController updateWithSnapshotJson:[[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:queueSnapshot options:0 error:nil] encoding:NSUTF8StringEncoding]];
    [queueControls removeAllObjects]; RadiusSettingsCollectSegmentControls(queueController.paneContainer,queueControls);
    Check(queueControls[@"chat:enter-during-turn"] != queueControl,@"Structural row changes still rebuild instead of leaving stale content");
    // AppKit can flatten the row into the window's backing layer. The animated
    // displacement must still equal the view-space distance between segments.
    NSWindow* coordinateWindow=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,400,100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    coordinateWindow.contentView.wantsLayer=YES;
    NSView* offsetRow=[[NSView alloc] initWithFrame:NSMakeRect(20,10,350,60)];[coordinateWindow.contentView addSubview:offsetRow];
    GlassSegmentTestControl* offsetPicker=[GlassSegmentTestControl segmentedControlWithLabels:@[@"System",@"Light",@"Dark"] trackingMode:NSSegmentSwitchTrackingSelectOne target:nil action:nil];
    offsetPicker.frame=NSMakeRect(20,10,224,32);offsetPicker.selectedSegment=0;[offsetRow addSubview:offsetPicker];
    NSRect offsetStart=offsetPicker.selectionGlass.frame;offsetPicker.selectedSegment=1;
    CABasicAnimation* offsetMotion=(id)[offsetPicker.selectionGlass.layer animationForKey:@"settings.selection.position"];
    Check(fabs(([offsetMotion.toValue pointValue].x-[offsetMotion.fromValue pointValue].x)-(offsetPicker.selectionGlass.frame.origin.x-offsetStart.origin.x))<0.001,@"Backing-layer ancestor offsets cannot leak into the moving lens displacement");

    PreferencesWindowController* c = [[PreferencesWindowController alloc] init];
    NSRect canvas = [c.window.contentView convertRect:c.window.contentView.bounds toView:nil];
    NSRect sidebarBounds = [c.settingsSidebar convertRect:c.settingsSidebar.bounds toView:nil];
    NSButton* closeButton = [c.window standardWindowButton:NSWindowCloseButton];
    NSRect closeBounds = [closeButton convertRect:closeButton.bounds toView:nil];
    NSRect searchBounds = [c.settingsSidebar.searchField convertRect:c.settingsSidebar.searchField.bounds toView:nil];
    Check(fabs(NSMaxY(canvas) - c.window.frame.size.height) < 1, @"Settings content reaches the top of the window");
    Check(fabs(NSMaxY(sidebarBounds) - NSMaxY(canvas)) < 1, @"Sidebar material reaches the top edge");
    Check(NSMaxY(searchBounds) < NSMinY(closeBounds), @"Search stays below native window buttons");
    Check(c.scrollView.frame.size.height == canvas.size.height,@"Page scrolling extends underneath the chrome");
    Check(c.scrollView.contentInsets.top == RadiusSettingsChromeHeight,@"Initial page clearance is an inset, not a separate layout band");
    Check(c.scrollView.contentView.bounds.origin.y == -RadiusSettingsChromeHeight,@"Initial scroll offset preserves the 72-point first group position");
    Check(c.window.titleVisibility == NSWindowTitleHidden, @"Pane titles do not create a separate visible header");
    NSDictionary* payload = @{@"type" : @"noop"};
    NSArray* rows = @[
      @{@"id" : @"files", @"kind" : @"section-header", @"label" : @"Files"},
      @{@"id" : @"editor",
        @"label" : @"Default IDE",
        @"menuOptions" : @[ @{@"label" : @"Visual Studio Code",
          @"selected" : @YES,
          @"actionPayload" : payload} ]},
      @{@"id" : @"extensions", @"kind" : @"section-header", @"label" : @"Extensions"},
      @{@"id" : @"overrides",
        @"kind" : @"checkbox",
        @"label" : @"Disable New Tab overrides",
        @"description" : @"Ignore extension New Tab Page overrides and keep Radius as the New Tab page. Existing extensions stay installed, and their other features continue to work.",
        @"checkboxValue" : @NO,
        @"actionPayload" : payload},
      @{@"id" : @"chat", @"kind" : @"section-header", @"label" : @"Chat"},
      @{@"id" : @"model",
        @"label" : @"Default effort",
        @"description" : @"Reasoning effort new agent chats start with.",
        @"menuOptions" : @[ @{@"label" : @"Medium",
          @"selected" : @YES,
          @"actionPayload" : payload} ]},
      @{@"id" : @"reasoning",
        @"kind" : @"checkbox",
        @"label" : @"Hide reasoning events",
        @"description" : @"Hide intermediate reasoning events from agent chats.",
        @"checkboxValue" : @YES,
        @"actionPayload" : payload},
      @{@"id" : @"sound",
        @"kind" : @"checkbox",
        @"label" : @"Agent Completion Sound",
        @"checkboxValue" : @YES,
        @"actionPayload" : payload}
    ];
    NSMutableDictionary* panes = [NSMutableDictionary dictionary];
    NSMutableArray* items = [NSMutableArray array];
    NSArray* ids = @[ @"account", @"tabs", @"privacy", @"chat", @"shortcuts", @"profiles", @"advanced", @"about" ];
    NSArray* symbols = @[ @"person.crop.circle", @"rectangle.on.rectangle", @"hand.raised", @"bubble.left.and.bubble.right", @"keyboard", @"person.2", @"gearshape.2", @"info.circle" ];
    for (NSUInteger i = 0; i < ids.count; i++) {
      NSString* key = ids[i];
      panes[key] = @{@"id" : key,
        @"kind" : @"rows",
        @"label" : key.capitalizedString,
        @"toolbarLabel" : key.capitalizedString,
        @"toolbarIcon" : symbols[i],
        @"rows" : [key isEqual:@"advanced"] ? rows : @[]};
      [items addObject:@{@"id" : key, @"paneId" : key}];
    }
    c.snapshot = @{@"selectedPaneId" : @"advanced", @"panes" : panes, @"toolbarItems" : items};
    c.selectedPaneId = @"advanced";
    [c rebuildToolbar];
    [c rebuildPaneContent];
    Check(c.settingsSidebar.visibleItems.count == 8, @"All pages are navigable");
    c.settingsSidebar.searchField.stringValue = @"new tab";
    [c.settingsSidebar reloadItems];
    Check(c.settingsSidebar.visibleItems.count == 1, @"Search finds row descriptions");
    Check([c.settingsSidebar.visibleItems[0][@"paneId"] isEqual:@"advanced"], @"Search returns the owning pane");
    c.settingsSidebar.searchField.stringValue = @"no matching setting";
    [c.settingsSidebar reloadItems];
    Check(c.settingsSidebar.visibleItems.count == 0 && !c.settingsSidebar.emptyLabel.hidden, @"Empty search has feedback");
    Check([c.selectedPaneId isEqual:@"advanced"], @"Filtering does not navigate away");
    c.settingsSidebar.searchField.stringValue = @"privacy";
    [c.settingsSidebar reloadItems];
    [c.settingsSidebar.tableView selectRowIndexes:[NSIndexSet indexSetWithIndex:0] byExtendingSelection:NO];
    Check([c.selectedPaneId isEqual:@"privacy"], @"Table selection navigates the actual controller");
    c.settingsSidebar.searchField.stringValue = @"";
    [c rebuildToolbar];
    [c selectPane:@"advanced" emitAction:NO];
    Check([c.settingsSidebar.visibleItems[(NSUInteger)c.settingsSidebar.tableView.selectedRow][@"paneId"] isEqual:@"advanced"], @"Programmatic navigation synchronizes the sidebar");

    NSTextField* first = Label(c.paneContainer, @"Default effort");
    NSTextField* second = Label(c.paneContainer, @"Hide reasoning events");
    Check(first && second && [first convertPoint:NSZeroPoint toView:c.paneContainer].y < [second convertPoint:NSZeroPoint toView:c.paneContainer].y, @"Rows follow snapshot reading order");
    NSTextField* caption = Label(c.paneContainer, @"Ignore extension New Tab Page overrides and keep Radius as the New Tab page. Existing extensions stay installed, and their other features continue to work.");
    Check(caption && caption.frame.size.height > 15 && NSMaxY(caption.frame) <= caption.superview.bounds.size.height, @"Long captions wrap within their group");
    for (NSView* view in Descendants(c.paneContainer)) {
      if ([view isKindOfClass:NSSwitch.class]) {
        NSSwitch* control = (NSSwitch*)view;
        Check(control.accessibilityLabel.length > 0, @"Switches have accessible labels");
        Check([objc_getAssociatedObject(control, kActionPayloadKey) isEqual:payload], @"Switches keep their original actions");
      }
    }
    NSDictionary* privacy = @{@"id" : @"privacy",
      @"rows" : @[
        @{@"id" : @"enable-content-blocking",
          @"kind" : @"checkbox",
          @"label" : @"Content blocking",
          @"checkboxValue" : @NO,
          @"actionPayload" : payload},
        @{@"id" : @"block-ads",
          @"kind" : @"checkbox",
          @"label" : @"Block ads",
          @"checkboxValue" : @YES,
          @"actionPayload" : payload}
      ]};
    for (NSView* sub in c.paneContainer.subviews.copy) [sub removeFromSuperview];
    [c renderDiaPrivacyPane:privacy];
    NSUInteger privacySwitches = 0;
    for (NSView* view in Descendants(c.paneContainer)) {
      if (![view isKindOfClass:NSSwitch.class]) continue;
      privacySwitches++;
      NSSwitch* control = (NSSwitch*)view;
      if ([control.accessibilityLabel isEqual:@"Block ads"]) {
        Check(!control.enabled, @"Privacy dependencies stay disabled when blocking is off");
      } else {
        Check(control.enabled, @"Content blocking can still be enabled");
      }
    }
    Check(privacySwitches == 2, @"Privacy renders both controls");
    for (NSString* paneId in @[ @"account", @"tabs", @"profiles", @"shortcuts", @"chat", @"about" ]) {
      NSMutableDictionary* fixture = [panes[paneId] mutableCopy];
      fixture[@"kind"] = paneId;
      panes[paneId] = fixture;
      [c selectPane:paneId emitAction:NO];
      Check(c.paneContainer.frame.size.width >= 580, @"Existing specialized panes retain their content width");
    }
    [c selectPane:@"advanced" emitAction:NO];
    [c rebuildPaneContent];
    for (NSString* paneId in ids) {
      NSString* previousPane = c.selectedPaneId;
      [c selectPane:paneId emitAction:YES];
      [NSApp sendEvent:SettingsNavigationKey(c.window,@"[")];
      Check([c.selectedPaneId isEqual:previousPane],@"Keyboard Back works across every settings pane");
      [NSApp sendEvent:SettingsNavigationKey(c.window,@"]")];
      Check([c.selectedPaneId isEqual:paneId],@"Keyboard Forward works across every settings pane");
    }
    while (c.navigationIndex > 0) [NSApp sendEvent:SettingsNavigationKey(c.window,@"[")];
    Check([c handleSettingsNavigationKeyEvent:SettingsNavigationKey(c.window,@"[")] && c.navigationIndex == 0,@"Back at the boundary is consumed without browser fallthrough");
    [c selectPane:@"advanced" emitAction:YES];
    for (NSString* theme in @[ @"light", @"dark" ]) {
      c.window.appearance = [NSAppearance appearanceNamed:[theme isEqual:@"dark"] ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
      [c.window.contentView layoutSubtreeIfNeeded];
      Check(SettingsViewUsesDarkAppearance(c.paneContainer) == [theme isEqual:@"dark"], @"Theme reaches native components");
    }
    RadiusSettingsValueStepper* stepper = [[RadiusSettingsValueStepper alloc] initWithFrame:NSMakeRect(0,0,112,28)];
    stepper.minimum = 10; stepper.maximum = 20; stepper.step = 2; stepper.valueSuffix = @" pt";
    stepper.doubleValue = 19; [stepper increment:nil];
    Check(stepper.doubleValue == 20 && !stepper.increase.enabled,@"Stepper clamps at the upper bound and disables increment");
    stepper.doubleValue = 10; [stepper decrement:nil];
    Check(stepper.doubleValue == 10 && !stepper.decrease.enabled,@"Stepper clamps at the lower bound and disables decrement");
    Check([stepper.valueLabel.stringValue isEqual:@"10 pt"],@"Stepper exposes formatted numeric value");
    stepper.enabled = NO; [stepper increment:nil]; Check(stepper.doubleValue == 10,@"Disabled stepper cannot edit values");
    RadiusSettingsGlassBackdrop* backdrop = RadiusSettingsControlBackdrop(c.settingsSidebar.searchField);
    NSRect originalSearch = c.settingsSidebar.searchField.frame;
    [c.settingsSidebar.searchField setFrameSize:NSMakeSize(150,32)];
    [c.settingsSidebar.searchField setFrameOrigin:NSMakePoint(12,60)];
    Check(NSEqualRects(backdrop.frame,c.settingsSidebar.searchField.frame),@"Glass follows independent origin and size changes");
    Check(backdrop.accessibilityChildren.count == 0,@"Decorative glass adds no accessibility children");
    c.settingsSidebar.searchField.frame = originalSearch;
    c.scrollView.scrollerStyle = NSScrollerStyleLegacy;
    Check(c.scrollView.scrollerStyle == NSScrollerStyleOverlay,@"System scrollbar preferences cannot reserve a page gutter");
    NSRect safeScreen = NSMakeRect(-1000,-500,800,600);
    for (NSNumber* edge in @[@(NSMinXEdge),@(NSMaxXEdge),@(NSMinYEdge),@(NSMaxYEdge)]) {
      NSRect frame = RadiusSettingsAnchoredPanelFrame(NSMakeRect(-210,85,10,10),NSMakeSize(260,360),safeScreen,(NSRectEdge)edge.integerValue);
      Check(NSContainsRect(NSInsetRect(safeScreen,8,8),frame),@"Popups clamp on screens with negative coordinates at every edge");
    }
    panes[@"profiles"] = @{@"id":@"profiles",@"kind":@"profiles",@"listRows":@[@{@"id":@"import-browser",@"label":@"Bring in profiles",@"buttonLabel":@"Bring In…",@"actionPayload":@{@"type":@"import-data",@"operation":@"open",@"kind":@"browser"}}],@"profiles":@{@"items":@[
      @{@"id":@"one",@"name":@"One"},@{@"id":@"two",@"name":@"Two"}]}};
    [c selectPane:@"profiles" emitAction:YES];
    BOOL hasProfileImport = NO;
    for (NSView* view in Descendants(c.paneContainer)) if ([view isKindOfClass:NSButton.class] && [(NSButton*)view action] == @selector(performNativeRowAction:)) {
      hasProfileImport = [(NSButton*)view action] == @selector(performNativeRowAction:) && [objc_getAssociatedObject(view,kActionPayloadKey)[@"type"] isEqual:@"import-data"];
    }
    Check(hasProfileImport,@"Profiles exposes the existing multi-browser import action");
    [c visitSettingsRoute:@{@"paneId":@"profiles",@"profileId":@"two"}];
    Check(c.showingProfileDetail && [c.selectedProfileId isEqual:@"two"],@"Details enter navigation history");
    NSDictionary* originalSnapshot = c.snapshot;
    NSMutableDictionary* refreshedSnapshot = [c.snapshot mutableCopy];
    refreshedSnapshot[@"metadata"] = @{@"profileId":@"one"};
    NSString* refreshJson = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:refreshedSnapshot options:0 error:nil] encoding:NSUTF8StringEncoding];
    Check([c updateWithSnapshotJson:refreshJson],@"Background snapshot refresh succeeds");
    Check(c.showingProfileDetail && [c.selectedProfileId isEqual:@"two"],@"Background refresh preserves the visited Profile rather than its opener");
    c.snapshot = originalSnapshot;
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"[")]; Check(!c.showingProfileDetail,@"Keyboard Back restores the profile list");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"]")]; Check(c.showingProfileDetail && [c.selectedProfileId isEqual:@"two"],@"Keyboard Forward restores the same profile detail");
    [c settingsGoBack:nil];
    panes[@"profiles"] = @{@"id":@"profiles",@"kind":@"profiles",@"profiles":@{@"items":@[@{@"id":@"one",@"name":@"One"}]}};
    [c settingsGoForward:nil]; Check(!c.showingProfileDetail,@"Removed detail IDs return to the list rather than another profile");
    [c settingsGoBack:nil]; [c selectPane:@"advanced" emitAction:YES];
    Check(c.navigationIndex+1 == c.navigationHistory.count,@"New navigation truncates the forward branch");
    [c.scrollView.contentView scrollToPoint:NSMakePoint(0,40)];
    CGFloat savedScroll = c.scrollView.contentView.bounds.origin.y;
    [c selectPane:@"profiles" emitAction:YES]; [c settingsGoBack:nil];
    Check(fabs(c.scrollView.contentView.bounds.origin.y-savedScroll)<1,@"Back restores page scroll position");
    NSDictionary* disconnect = @{@"type":@"disconnect-provider",@"provider":@"codex"};
    panes[@"chat"] = @{@"id":@"chat",@"kind":@"chat",@"chat":@{@"agentRows":@[@{@"id":@"codex",@"label":@"Codex",@"disconnectActionPayload":disconnect}]}};
    [c selectPane:@"chat" emitAction:YES];
    NSButton* agentRow = nil;
    for (NSView* view in Descendants(c.paneContainer)) if ([view isKindOfClass:NSButton.class]) {
      NSButton* button = (NSButton*)view;
      Check(button.action != @selector(showChatAgentMenu:),@"Agent overview exposes navigation rather than configuration menus");
      if (button.action == @selector(showChatAgentDetail:)) agentRow = button;
    }
    Check(agentRow != nil,@"Agent overview has a selectable detail row");
    [agentRow performClick:nil];
    Check(c.showingChatDetail,@"Clicking the agent row opens its settings");
    BOOL hasDisconnect = NO;
    for (NSView* view in Descendants(c.chatDetailContainer)) if ([view isKindOfClass:NSButton.class]) {
      NSButton* button = (NSButton*)view;
      if ([button.title isEqual:@"Disconnect"] && button.action == @selector(performNativeRowAction:) &&
          [objc_getAssociatedObject(button,kActionPayloadKey) isEqual:disconnect]) hasDisconnect = YES;
    }
    Check(hasDisconnect,@"Menu-only disconnect remains actionable inside agent settings");
    NSDictionary* connect = @{@"type":@"connect-agent",@"agent":@"codex"};
    NSMutableDictionary* subscription = [@{@"id":@"subscription",@"label":@"Subscription",@"description":@"Connect your subscription.",@"setupStatus":@"configured",@"buttonLabel":@"Manage",@"actionPayload":connect,@"disconnectActionPayload":disconnect} mutableCopy];
    NSDictionary* connectedAgent = @{@"id":@"codex",@"label":@"Codex",@"description":@"OpenAI coding agent",@"runtimeVersion":@"1.2.3",@"setupStatus":@"configured",@"disconnectActionPayload":disconnect,@"setupLanes":@[subscription]};
    [c refreshChatDetailForAgent:connectedAgent];
    Check(Label(c.chatDetailContainer,@"OpenAI coding agent\nVersion 1.2.3") != nil,@"Agent details show the supplied runtime version beneath the description");
    NSInteger disconnectCount = 0;
    Check(Label(c.chatDetailContainer,@"Configured") == nil,@"Connected agent detail omits the Configured badge");
    for (NSView* view in Descendants(c.chatDetailContainer)) if ([view isKindOfClass:NSButton.class]) {
      NSButton* button = (NSButton*)view;
      Check(![button.title isEqual:@"Make Default Harness"] && ![button.title isEqual:@"Manage"],@"Agent detail omits default-harness and Manage actions");
      if ([button.title isEqual:@"Disconnect"]) {
        disconnectCount++;
        Check(button.enabled && [objc_getAssociatedObject(button,kActionPayloadKey) isEqual:disconnect],@"Connected card dispatches the real disconnect payload");
      }
    }
    Check(disconnectCount==1,@"Connected subscription presents exactly one Disconnect button");
    subscription[@"setupStatus"]=@"missing";subscription[@"buttonLabel"]=@"Connect";[subscription removeObjectForKey:@"disconnectActionPayload"];
    FlippedView* reconnectDocument=[[FlippedView alloc] initWithFrame:NSMakeRect(0,0,500,300)];
    [c addChatSetupLanesSection:@[subscription] agent:connectedAgent startY:0 width:500 document:reconnectDocument];
    BOOL reconnects=NO;
    for (NSView* view in Descendants(reconnectDocument)) if ([view isKindOfClass:NSButton.class] && [[(NSButton*)view title] isEqual:@"Connect"]) reconnects=[objc_getAssociatedObject(view,kActionPayloadKey) isEqual:connect];
    Check(reconnects,@"Disconnected subscriptions retain their Connect action");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"[")]; Check(!c.showingChatDetail,@"Keyboard Back restores the AI list");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"]")]; Check(c.showingChatDetail && [c.selectedChatAgentId isEqual:@"codex"],@"Keyboard Forward restores agent details");
    [c selectPane:@"advanced" emitAction:YES];
    NSDictionary* chord = @{@"id":@"tabs.new",@"label":@"New Tab",@"description":@"Open a tab",@"accelerator":@"CommandOrControl+Shift+T",@"display":@"⇧⌘T"};
    Check(RadiusSettingsShortcutMatches(chord,@"cmd+shift+t"),@"Shortcut search understands Electron modifier aliases");
    Check(RadiusSettingsShortcutMatches(chord,@"⇧⌘T"),@"Shortcut search understands macOS key glyphs");
    Check(!RadiusSettingsShortcutMatches(chord,@"cmd+t"),@"Chord search distinguishes Shift-modified bindings");
    [c selectPane:@"shortcuts" emitAction:YES];
    for (NSView* view in Descendants(c.paneContainer)) if ([view isKindOfClass:ShortcutRecorderControl.class]) {
      ShortcutRecorderControl* recorder = (ShortcutRecorderControl*)view;
      Check(recorder.filledKeycap && recorder.frame.size.width == 160 && recorder.frame.size.height == 24,@"Rex recorder geometry is shared by shortcut rows");
      recorder.enabled = NO;
      Check(!recorder.acceptsFirstResponder && ![recorder accessibilityPerformPress],@"Read-only bindings cannot enter recording through keyboard or accessibility");
      recorder.enabled = YES;
    }
    NSTextField* stableSearch = c.shortcutSearchField;
    c.shortcutSearchQuery = @"cmd+shift+t"; [c rebuildShortcutResultsForPane:[c currentShortcutsPane]];
    Check(c.shortcutSearchField == stableSearch && stableSearch.superview == c.pageChrome,@"Filtering retains the field editor's host");
    Check(c.scrollView.contentInsets.top == 104 && c.pageChrome.frame.size.height == 104,@"Shortcut filter has a fixed shelf above scrolling results");
    NSRect pinnedFrame = stableSearch.frame;
    [c.scrollView.contentView scrollToPoint:NSMakePoint(0,80)];
    Check(NSEqualRects(stableSearch.frame,pinnedFrame),@"Shortcut filter does not scroll with result rows");
    [c showCreateProfilePage:nil];
    Check(c.creatingProfile && c.profileSheet == nil && !c.profileCreateButton.enabled,@"Profile creation is an unsaved page with validation");
    c.profileNameField.stringValue = @"Draft"; [c controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification object:c.profileNameField]];
    Check(c.profileCreateButton.enabled,@"Valid draft names enable Create");
    [c cancelProfileDraft:nil];
    Check(!c.creatingProfile && c.navigationIndex+1 == c.navigationHistory.count,@"Cancel discards the draft destination");
    [c selectPane:@"advanced" emitAction:YES];
    panes[@"spaces"] = @{@"id":@"spaces",@"kind":@"spaces",@"spaces":@{
      @"items":@[@{@"id":@"space-one",@"name":@"Projects",@"profileId":@"one",@"profileName":@"One",@"colorId":@"blue",@"canDelete":@YES,@"tabCount":@0,@"defaultDownloadDirectory":@"/Users/example/Downloads"}],
      @"profiles":@[@{@"id":@"one",@"name":@"One"},@{@"id":@"two",@"name":@"Two"}],@"defaultProfileId":@"one",
      @"colorOptions":@[@{@"id":@"blue",@"label":@"Blue",@"hex":@"#3296BF"}]}};
    for (NSString* editor in @[@"icon", @"rename", @"theme"]) {
      PreferencesWindowController* linked = [[PreferencesWindowController alloc] init];
      NSMutableDictionary* linkedSnapshot = [c.snapshot mutableCopy];
      linkedSnapshot[@"selectedPaneId"] = @"spaces";
      linkedSnapshot[@"metadata"] = @{@"spaceId":@"space-one", @"spaceEditor":editor};
      NSString* json = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:linkedSnapshot options:0 error:nil] encoding:NSUTF8StringEncoding];
      Check([linked showWithSnapshotJson:json], @"Space menu opens native Settings");
      Check([linked.selectedSpaceId isEqual:@"space-one"], @"Space menu targets the clicked identity");
      if ([editor isEqual:@"icon"]) Check(linked.spaceIconPopover.isShown, @"Icon command opens its picker");
      if ([editor isEqual:@"theme"]) Check(linked.spaceLookPopover.isShown, @"Theme command opens its editor");
      if ([editor isEqual:@"rename"]) Check(linked.spaceNameField.currentEditor != nil, @"Rename command focuses the Space name");
      [linked.spaceIconPopover performClose:nil]; [linked.spaceLookPopover performClose:nil]; [linked.window orderOut:nil];
    }
    [c selectPane:@"spaces" emitAction:YES];
    Check(!c.selectedSpaceId.length && !c.creatingSpace,@"Spaces opens its independent list");
    [c visitSettingsRoute:@{@"paneId":@"spaces",@"spaceId":@"space-one"}];
    Check([c.spaceNameField.stringValue isEqual:@"Projects"],@"Space detail uses Space identity, not Profile identity");
    Check(Label(c.paneContainer,@"Save downloads to") != nil && Label(c.paneContainer,@"For this Space on this Mac.") != nil,@"Space download settings have a local-device scope");
    Check(Label(c.paneContainer,@"Delete Space") != nil && Label(c.paneContainer,@"It has no tabs to close.") != nil,@"Space deletion describes its tabs");
    NSButton* downloadPicker = nil;
    for (NSView* view in Descendants(c.paneContainer)) if ([view isKindOfClass:NSButton.class] && [view.accessibilityLabel isEqual:@"Save downloads to"]) downloadPicker = (NSButton*)view;
    Check(downloadPicker != nil,@"Space download chooser is accessible");
    [c showSpaceDownloadMenu:downloadPicker];
    RadiusSettingsPopUpButton* downloadMenu = objc_getAssociatedObject(downloadPicker,&kRadiusSettingsMenuPresenter);
    Check(downloadMenu.displayedMenu.itemArray.count == 3 && [downloadMenu.displayedMenu.itemArray.firstObject state] == NSControlStateValueOn,@"Space destination menu offers inheritance and folder selection");
    [downloadMenu dismissChoices];
    NSButton* signins = nil;
    for (NSView* view in Descendants(c.paneContainer)) if ([view isKindOfClass:NSButton.class] && [view.accessibilityLabel isEqual:@"Share sign-ins with Profile"]) signins = (NSButton*)view;
    Check([signins isKindOfClass:RadiusSettingsPopUpButton.class],@"Existing Space sign-ins open a selection menu");
    [signins performClick:nil];
    RadiusSettingsPopUpButton* signinsMenu = (RadiusSettingsPopUpButton*)signins;
    Check(signinsMenu.choicePanel.isVisible,@"Clicking the existing Space Profile displays the dropdown");
    SaveSettingsArtifact(signinsMenu.choicePanel.contentView,@"/tmp/radius-space-profile-menu.png");
    Check(signinsMenu.displayedMenu.numberOfItems == 2,@"All regular Profiles appear in the sign-in menu");
    Check([signinsMenu.displayedMenu.itemArray[0] state] == NSControlStateValueOn && [signinsMenu.displayedMenu.itemArray[1] state] == NSControlStateValueOff,@"Current Space Profile is checkmarked");
    Check([signinsMenu.displayedMenu.itemArray[1] action] == @selector(chooseSpaceProfile:),@"Profile choice uses the shared selection handler");
    [signinsMenu dismissChoices];
    [c confirmDeleteSpace:nil];
    Check(c.spaceDeletePanel.isVisible,@"Space deletion requires confirmation");
    [c.spaceDeletePanel cancelQuestion:nil];
    Check(!c.spaceDeletePanel.isVisible,@"Space deletion can be cancelled");
    SaveSettingsArtifact(c.paneContainer,@"/tmp/radius-space-settings-cards.png");
    [c settingsGoBack:nil]; Check(!c.selectedSpaceId.length,@"Back returns to Spaces list");
    [c settingsGoForward:nil]; Check([c.selectedSpaceId isEqual:@"space-one"],@"Forward restores Space detail");
    // Deliver through NSApplication so the installed local monitor, not just
    // the controller action, is exercised without synthesizing global input.
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"[")];
    Check(!c.selectedSpaceId.length,@"Command-[ dispatches through AppKit to the Spaces list");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"]")];
    Check([c.selectedSpaceId isEqual:@"space-one"],@"Command-] dispatches through AppKit to Space details");
    NSUInteger keyboardIndex = c.navigationIndex;
    Check([c handleSettingsNavigationKeyEvent:SettingsNavigationKey(c.window,@"]")] && c.navigationIndex == keyboardIndex,
      @"Forward at the boundary is consumed without browser fallthrough");
    Check(![c handleSettingsNavigationKeyEvent:SettingsNavigationKey(c.window,@"[",0)],@"Plain brackets remain text input");
    Check(![c handleSettingsNavigationKeyEvent:SettingsNavigationKey(c.window,@"[",NSEventModifierFlagCommand|NSEventModifierFlagShift)],@"Other modified chords are untouched");
    Check(![c handleSettingsNavigationKeyEvent:SettingsNavigationKey(c.window,[NSString stringWithFormat:@"%C",(unichar)NSLeftArrowFunctionKey])],@"Command-arrow text editing remains untouched");
    Check(![c handleSettingsNavigationKeyEvent:SettingsNavigationKey(hoverWindow,@"[")],@"Other windows keep their own navigation");
    NSPanel* blockingPanel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0,0,100,100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    [c.window addChildWindow:blockingPanel ordered:NSWindowAbove];
    Check([c handleSettingsNavigationKeyEvent:SettingsNavigationKey(blockingPanel,@"[")] && c.navigationIndex == keyboardIndex,@"Modal child panels consume history shortcuts");
    Check([c handleSettingsNavigationKeyEvent:SettingsNavigationKey(c.window,@"[")] && c.navigationIndex == keyboardIndex,@"Navigation cannot run behind a modal child");
    [c.window removeChildWindow:blockingPanel];
    RadiusSettingsPopover* transient = [[RadiusSettingsPopover alloc] init];
    transient.panel = [[RadiusSettingsPopoverWindow alloc] initWithContentRect:NSMakeRect(0,0,100,100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    transient.panel.owner = transient;
    [c.window addChildWindow:transient.panel ordered:NSWindowAbove];
    Check([c handleSettingsNavigationKeyEvent:SettingsNavigationKey(transient.panel,@"[")] && !transient.isShown && !c.selectedSpaceId.length,@"Navigation from popovers dismisses them and visits history");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"]")];
    ShortcutRecorderControl* navigationRecorder = [[ShortcutRecorderControl alloc] initWithFrame:NSMakeRect(0,0,160,24)];
    navigationRecorder.commandId = @"nav.back";
    [c.paneContainer addSubview:navigationRecorder];
    Check([c.window makeFirstResponder:navigationRecorder],@"Shortcut recorder receives focus");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"[")];
    Check(c.navigationIndex == keyboardIndex && !navigationRecorder.recordingShortcut,@"Recorder captures navigation chord without visiting history");
    [c.window makeFirstResponder:nil]; [navigationRecorder removeFromSuperview];
    [c showSpaceProfileSettings:nil];
    Check([c.selectedPaneId isEqual:@"profiles"] && [c.selectedProfileId isEqual:@"one"],@"Sign-ins links to the associated Profile");
    [c settingsGoBack:nil]; Check([c.selectedSpaceId isEqual:@"space-one"],@"Back from Profile restores Space");
    [c showCreateSpacePage:nil];
    Check(c.creatingSpace && !c.spaceCreateButton.enabled,@"Add Space is an unsaved full page");
    c.spaceNameField.stringValue = @"Research";
    [c controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification object:c.spaceNameField]];
    Check(c.spaceCreateButton.enabled,@"Named Space with a Profile enables Create");
    Check([c.window makeFirstResponder:c.spaceNameField],@"Space name accepts keyboard focus");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"[")];
    Check(!c.creatingSpace,@"Navigation works while the native text editor is focused");
    [NSApp sendEvent:SettingsNavigationKey(c.window,@"]")];
    Check(c.creatingSpace && [c.spaceNameField.stringValue isEqual:@"Research"],@"History preserves unsaved Space drafts");
    c.spaceNameField.stringValue = [@"x" stringByPaddingToLength:81 withString:@"x" startingAtIndex:0];
    [c controlTextDidChange:[NSNotification notificationWithName:NSControlTextDidChangeNotification object:c.spaceNameField]];
    Check(!c.spaceCreateButton.enabled,@"Space names enforce the storage limit");
    [c cancelSpaceDraft:nil];
    Check(!c.creatingSpace && c.navigationIndex+1 == c.navigationHistory.count,@"Cancel discards Space draft history");
    [c selectPane:@"advanced" emitAction:YES];
    // Exercise the real menu content without ordering a window onto the user's
    // display. In particular, filtering must preserve the native field editor.
    RadiusSettingsPopUpButton* menu = [[RadiusSettingsPopUpButton alloc] initWithFrame:NSMakeRect(20,20,180,28) pullsDown:NO];
    [c.paneContainer addSubview:menu]; menu.menu.autoenablesItems = NO;
    for (NSInteger i=0;i<12;i++) [menu addItemWithTitle:[NSString stringWithFormat:@"Option %ld",(long)i]];
    [menu selectItemAtIndex:0]; [menu itemAtIndex:1].enabled = NO;
    MenuActionProbe* probe = [[MenuActionProbe alloc] init]; menu.target = probe; menu.action = @selector(choose:);
    menu.displayedMenu = menu.menu; menu.parentMenus = [NSMutableArray array];
    MenuHoverTestPanel* menuHoverPanel = [[MenuHoverTestPanel alloc] initWithContentRect:NSMakeRect(0,0,240,100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    menuHoverPanel.testKeyWindow=YES; menuHoverPanel.testPointer=NSMakePoint(-100,-100);
    menu.choicePanel=menuHoverPanel; menuHoverPanel.owner=menu;
    [menu rebuildChoices:@""];
    Check(menu.choiceRows.count == 12 && menu.menuSearch != nil,@"Long menus expose search and all choices");
    Check(menu.choicePanel.frame.size.width == 260,@"Searchable menus use a compact 260-point baseline");
    Check(RadiusSettingsControlBackdrop(menu.menuSearch) == nil,@"Menu search is separate from sidebar glass");
    [menu selectItemAtIndex:11]; [menu rebuildChoices:@""];
    Check(NSIntersectsRect(menu.choiceRows.lastObject.frame,menu.menuScroll.documentVisibleRect),@"Opening a long menu reveals its selected choice");
    [menu selectItemAtIndex:0]; [menu rebuildChoices:@""];
    NSRect initialMenuFrame = menu.choicePanel.frame; NSRectEdge initialEdge = menu.anchorEdge;
    NSTextField* search = menu.menuSearch; NSView* surface = menu.choicePanel.contentView;
    [menu moveChoice:1];
    Check(menu.highlightedChoice == 2,@"Keyboard navigation skips disabled choices");
    Check(menu.choiceRows[0].selected && !menu.choiceRows[0].activeChoice && menu.choiceRows[2].activeChoice,@"The selected checkmark is separate from the single active highlight");
    menuHoverPanel.testPointer=[menu.choiceRows[3] convertPoint:NSMakePoint(20,14) toView:nil];
    for (RadiusSettingsMenuRow* row in menu.choiceRows) [row updateTrackingAreas];
    Check(menu.highlightedChoice == 3 && menu.choiceRows[3].activeChoice && !menu.choiceRows[2].activeChoice,@"Pointer hover updates the keyboard choice and clears the previous highlight");
    [menu moveChoice:1];
    Check(menu.highlightedChoice == 4,@"Keyboard navigation continues from the hovered option");
    menuHoverPanel.testPointer=[menu.choiceRows[1] convertPoint:NSMakePoint(20,14) toView:nil];
    for (RadiusSettingsMenuRow* row in menu.choiceRows) [row.hoverTracker refresh];
    Check(menu.highlightedChoice == -1,@"Disabled choices do not become active on hover");
    menuHoverPanel.testKeyWindow=NO;menuHoverPanel.testParent=hoverWindow;hoverWindow.testKeyWindow=YES;
    menuHoverPanel.testPointer=[menu.choiceRows[3] convertPoint:NSMakePoint(20,14) toView:nil];
    for (RadiusSettingsMenuRow* row in menu.choiceRows) [row updateTrackingAreas];
    Check(menu.highlightedChoice==3 && menu.choiceRows[3].hovered,@"A non-key menu still hovers while its settings parent keeps focus");
    hoverWindow.testKeyWindow=NO;
    for (RadiusSettingsMenuRow* row in menu.choiceRows) [row.hoverTracker refresh];
    Check(menu.highlightedChoice==-1,@"Menu hover clears when its parent loses focus");
    menuHoverPanel.testKeyWindow=YES;menuHoverPanel.testParent=nil;menuHoverPanel.testPointer=NSMakePoint(-100,-100);
    [menu chooseRow:menu.choiceRows[1]];
    Check(probe.count == 0 && menu.choicePanel != nil,@"Disabled options cannot dispatch or dismiss");
    [menu rebuildChoices:@"Option 11"];
    Check(menu.menuSearch == search && menu.choicePanel.contentView == surface,@"Filtering preserves the field and its host");
    Check(menu.choiceRows.count == 1,@"Filtering uses choice text");
    Check(menu.anchorEdge == initialEdge,@"Filtering never flips the popup to the other side");
    Check(fabs((initialEdge == NSMinYEdge ? NSMaxY(initialMenuFrame)-NSMaxY(menu.choicePanel.frame) : NSMinY(initialMenuFrame)-NSMinY(menu.choicePanel.frame)))<1,@"Filtering keeps the anchored edge stationary");
    [menu chooseRow:menu.choiceRows.firstObject];
    Check(probe.count == 1 && [probe.value isEqual:@"Option 11"],@"Choice dispatch preserves native target/action exactly once");
    Check(menu.choicePanel == nil && menu.menuSearch == nil,@"Choice releases popup state");
    [menu removeAllItems]; [menu addItemWithTitle:@"Always"]; [menu addItemWithTitle:@"Never"];
    menu.displayedMenu = menu.menu; menu.choseAnchorEdge = NO;
    menu.choicePanel = [[RadiusSettingsMenuPanel alloc] initWithContentRect:NSMakeRect(0,0,240,100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    [menu rebuildChoices:@""];
    Check(menu.choicePanel.frame.size.width == 176 && !menu.menuSearch,@"Short menus size to their content without a search field");
    menu.choicePanel.owner=menu;
    Check(!menu.choicePanel.canBecomeKeyWindow,@"Compact menus preserve the settings window's key appearance");
    Check(menu.menuSurface.material == NSVisualEffectMaterialMenu && menu.menuSurface.blendingMode == NSVisualEffectBlendingModeBehindWindow,@"Popup shell uses native behind-window menu material");
    Check(menu.choiceRows.firstObject.frame.origin.x == RadiusSettingsMenuInset && menu.choiceRows.firstObject.frame.origin.y == RadiusSettingsMenuInset,@"Small menus have symmetric inset space");
    Check(menu.menuSurface.maskImage != nil && menu.menuSurface.layer.borderWidth == (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldIncreaseContrast ? 1 : 0),@"Popup backdrop has rounded masking without a doubled normal outline");
    NSRect valueAnchor = [c.window convertRectToScreen:[menu convertRect:menu.bounds toView:nil]];
    NSRect safeFrame = NSInsetRect(c.window.screen.visibleFrame,8,8);
    CGFloat selectedCenter = NSMaxY(menu.choicePanel.frame)-NSMidY(menu.choiceRows.firstObject.frame);
    if (NSContainsRect(safeFrame,NSInsetRect(menu.choicePanel.frame,-1,-1))) {
      Check(fabs(selectedCenter-NSMidY(valueAnchor))<1,@"Compact popup opens with the selected row over the field value");
    }
    [menu dismissChoices];
    menu.menuOnly = YES;
    NSMenu* commandsMenu = [[NSMenu alloc] init];
    [commandsMenu addItemWithTitle:@"Reset" action:nil keyEquivalent:@""];
    [commandsMenu addItemWithTitle:@"Configure" action:nil keyEquivalent:@""];
    menu.menu = commandsMenu; menu.displayedMenu = commandsMenu;
    menu.choicePanel = [[RadiusSettingsMenuPanel alloc] initWithContentRect:NSMakeRect(0,0,240,100) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    [menu rebuildChoices:@""];
    Check(!menu.choiceRows.firstObject.selected,@"Action menus do not invent a selected first command");
    [menu dismissChoices];
    Check([menu hitTest:NSMakePoint(22,22)] == nil,@"Menu-only presenters never intercept their anchor's next click");
    [menu removeFromSuperview];
    RadiusSettingsColorEditor* lookEditor=[[RadiusSettingsColorEditor alloc]initWithFrame:NSZeroRect];
    __block NSInteger lookCommits=0; __block NSDictionary* committedLook=nil;
    lookEditor.onLookCommit=^(NSDictionary* value){lookCommits++;committedLook=value;};
    [lookEditor removeColor:nil]; Check(lookEditor.field.colors.count==1,@"Look keeps at least one color");
    [lookEditor addColor:nil];[lookEditor addColor:nil];[lookEditor addColor:nil];
    Check(lookEditor.field.colors.count==3 && !lookEditor.addButton.enabled,@"Look caps points at three");
    NSButton* paletteChoice=[NSButton new];paletteChoice.tag=0;
    lookEditor.palettePage=0;[lookEditor pickColor:paletteChoice];
    Check(lookEditor.field.colors.count==1,@"Solid palette replaces the complete gradient");
    lookEditor.palettePage=1;[lookEditor pickColor:paletteChoice];
    Check(lookEditor.field.colors.count==3,@"Gradient palette installs its complete set");
    [lookEditor.glassSlider accessibilityPerformDecrement];
    Check(!lookEditor.glassSlider.glass && lookEditor.glassSlider.doubleValue==1,@"Glass endpoint is separate from Transparency 100 percent");
    [lookEditor.glassSlider accessibilityPerformIncrement];
    Check(lookEditor.glassSlider.glass,@"Incrementing full transparency returns to Glass");
    [lookEditor.grainSlider accessibilityPerformIncrement];
    Check(fabs([committedLook[@"grain"]doubleValue]-0.10)<0.001 && lookCommits>0,@"Texture controls commit actual Look values");
    lookEditor.appearancePicker.selectedSegment=2;[lookEditor changeAppearance:nil];
    Check([committedLook[@"appearance"]isEqual:@"dark"],@"Appearance selection commits the override");
    NSButton* drawing=[NSButton new];drawing.identifier=@"life";[lookEditor chooseDrawing:drawing];
    Check([committedLook[@"drawings"]isEqual:@"life"],@"Drawing selection commits the pattern");
    CFTimeInterval iconStarted=CACurrentMediaTime();
    VirtualIconPickerProbe* iconPicker;
    @autoreleasepool {iconPicker=[[VirtualIconPickerProbe alloc]initWithFrame:NSZeroRect];}
    Check(iconPicker.itemRequests>0 && iconPicker.itemRequests<100,@"Opening the full catalogue requests only viewport items");
    CFTimeInterval iconOpenDuration=CACurrentMediaTime()-iconStarted;
    iconPicker.tabs.selectedSegment=1;iconPicker.search.stringValue=@"leaf";[iconPicker rebuildGrid];
    Check(iconPicker.entries.count==1,@"Icon search filters the symbol catalogue");
    __block NSString* pickedIcon=nil;iconPicker.onChoose=^(NSString* icon){pickedIcon=icon;};
    [(NSButton*)[iconPicker.collection itemAtIndexPath:[NSIndexPath indexPathForItem:0 inSection:0]].view performClick:nil];
    Check([pickedIcon isEqual:@"symbol:leaf"],@"Icon selection returns a persistable identity");
    Check(iconPicker.tabs.segmentCount==2,@"The picker offers only Emoji and Icon");
    NSWindow* iconWindow=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,320,382) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    iconWindow.contentView=iconPicker;
    NSView* stableIconDocument=iconPicker.scroll.documentView;
    iconPicker.tabs.selectedSegment=0;iconPicker.search.stringValue=@"";[iconPicker rebuildGrid];
    [iconWindow.contentView layoutSubtreeIfNeeded];
    Check(iconPicker.entries.count>2000,@"The full emoji catalogue remains available");
    NSRect firstIcon=[iconPicker.collection.collectionViewLayout layoutAttributesForItemAtIndexPath:[NSIndexPath indexPathForItem:0 inSection:0]].frame;
    NSRect eighthIcon=[iconPicker.collection.collectionViewLayout layoutAttributesForItemAtIndexPath:[NSIndexPath indexPathForItem:7 inSection:0]].frame;
    NSRect ninthIcon=[iconPicker.collection.collectionViewLayout layoutAttributesForItemAtIndexPath:[NSIndexPath indexPathForItem:8 inSection:0]].frame;
    Check(firstIcon.size.width==36 && firstIcon.size.height==32 && fabs(eighthIcon.origin.x-firstIcon.origin.x-266)<0.01 && fabs(ninthIcon.origin.y-firstIcon.origin.y-34)<0.01,@"Virtual layout preserves eight columns and the original cell spacing");
    Check(VisibleIconItemCount(iconPicker.collection)>0 && VisibleIconItemCount(iconPicker.collection)<100,@"Only the emoji viewport is realized, not the full catalogue");
    for(NSUInteger index=0;index<iconPicker.entries.count;index+=400) {
      @autoreleasepool {
      NSIndexPath* path=[NSIndexPath indexPathForItem:index inSection:0];
      [iconPicker.collection scrollToItemsAtIndexPaths:[NSSet setWithObject:path] scrollPosition:NSCollectionViewScrollPositionTop];
      [iconPicker.collection layoutSubtreeIfNeeded];
      NSButton* cell=(id)[iconPicker.collection itemAtIndexPath:path].view;
      Check(cell && [cell.identifier isEqual:iconPicker.entries[index][0]],@"Recycled cells bind the icon at the scrolled index");
      [iconPicker.collection displayIfNeeded];[CATransaction flush];
      [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.001]];
      }
      Check(VisibleIconItemCount(iconPicker.collection)<100,@"Live collection items remain bounded while scrolling the entire catalogue");
    }
    // AppKit owns the offscreen reuse cache, whose size is not the visible count.
    Check(iconPicker.reusedRequests>0,@"The native collection actually dequeues existing items for reuse");
    NSUInteger last=iconPicker.entries.count-1;
    NSIndexPath* lastPath=[NSIndexPath indexPathForItem:last inSection:0];
    [iconPicker.collection scrollToItemsAtIndexPaths:[NSSet setWithObject:lastPath] scrollPosition:NSCollectionViewScrollPositionBottom];
    [iconPicker.collection layoutSubtreeIfNeeded];
    [(NSButton*)[iconPicker.collection itemAtIndexPath:lastPath].view performClick:nil];
    Check([pickedIcon isEqual:iconPicker.entries[last][0]],@"A recycled last-page cell chooses the correct stored identity");
    iconPicker.search.stringValue=@"no such space icon 92817";[iconPicker rebuildGrid];
    Check(iconPicker.entries.count==0 && !iconPicker.emptyLabel.hidden,@"Empty search clears the virtual grid and shows feedback");
    iconPicker.tabs.selectedSegment=1;iconPicker.search.stringValue=@"leaf";[iconPicker rebuildGrid];
    Check(iconPicker.scroll.documentView==stableIconDocument && iconPicker.scroll.contentView.bounds.origin.y==0,@"Filtering retains the document and resets its scroll position");
    NSButton* symbolCell=(id)[iconPicker.collection itemAtIndexPath:[NSIndexPath indexPathForItem:0 inSection:0]].view;
    Check(symbolCell.image && symbolCell.title.length==0 && [symbolCell.identifier isEqual:@"symbol:leaf"],@"Reusing emoji cells for symbols clears stale glyphs");
    pickedIcon=nil;
    [iconPicker.collection keyDown:[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil characters:@"\r" charactersIgnoringModifiers:@"\r" isARepeat:NO keyCode:36]];
    Check([pickedIcon isEqual:@"symbol:leaf"],@"Return activates the selected virtual icon");
    Check(RadiusSpaceEmojiCatalog()==RadiusSpaceEmojiCatalog(),@"Searches share the immutable emoji catalogue");
    CFTimeInterval iconSearchStarted=CACurrentMediaTime();
    iconPicker.tabs.selectedSegment=0;
    for(NSString* query in @[@"s",@"st",@"sta",@"star",@"",@"flag",@"leaf"]) {iconPicker.search.stringValue=query;[iconPicker rebuildGrid];}
    NSLog(@"Icon virtualization: %lu catalogue entries, %lu recycled-item requests; opening %.1fms, 7 filter updates %.1fms",(unsigned long)RadiusSpaceEmojiCatalog().count,(unsigned long)iconPicker.reusedRequests,iconOpenDuration*1000,(CACurrentMediaTime()-iconSearchStarted)*1000);

    const CGFloat grabOffsets[] = {2.0,22.0,42.0};
    for (CGFloat grabOffset : grabOffsets) {
      // Same row center and travel produce the same slot at every grab point.
      Check(RadiusSpaceDragDestination(4,4+44+grabOffset,grabOffset)==1,@"Source stays in its starting slot");
      Check(RadiusSpaceDragDestination(4,4+44+grabOffset-21.9,grabOffset)==1,@"Upward swap waits for the midpoint");
      Check(RadiusSpaceDragDestination(4,4+44+grabOffset-22.1,grabOffset)==0,@"Upward swap crosses the same midpoint from every grab point");
      Check(RadiusSpaceDragDestination(4,4+44+grabOffset+21.9,grabOffset)==1,@"Downward swap waits for the midpoint");
      Check(RadiusSpaceDragDestination(4,4+44+grabOffset+22.1,grabOffset)==2,@"Downward swap crosses the same midpoint from every grab point");
      Check(RadiusSpaceDragDestination(4,-500,grabOffset)==0 && RadiusSpaceDragDestination(4,900,grabOffset)==3,@"Overshoot clamps to the end slots");
    }
    Check(RadiusSpaceDragDestination(0,40,22)==NSNotFound,@"Empty lists reject drag destinations");
    RadiusSettingsSpaceList* reorderList=[[RadiusSettingsSpaceList alloc]initWithFrame:NSMakeRect(0,0,400,176)];
    reorderList.spaceIds=@[@"a",@"b",@"c"];
    __block NSArray* reordered=nil;reorderList.onReorder=^(NSArray* ids){reordered=ids;};
    RadiusSettingsSpaceRow* dragged=[RadiusSettingsSpaceRow buttonWithTitle:@"A" target:nil action:nil];dragged.spaceId=@"a";[reorderList addSubview:dragged];
    for (NSNumber* width in @[@400,@532,@720]) {
      dragged.frame=NSMakeRect(0,4,width.doubleValue,RadiusSpaceRowHeight);
      NSDraggingItem* dragItem=[dragged spaceDraggingItem];
      NSArray<NSDraggingImageComponent*>* components=dragItem.imageComponents;
      Check(NSEqualRects(dragItem.draggingFrame,dragged.bounds) && components.count==1,@"Space drag starts with the complete source row bounds");
      NSDraggingImageComponent* component=components.firstObject;
      Check(![component.key isEqual:NSDraggingImageComponentIconKey] && ![component.key isEqual:NSDraggingImageComponentLabelKey],@"Full-row preview cannot be treated as a shrinkable file icon or label");
      NSImage* image=component.contents;
      Check(NSEqualSizes(component.frame.size,dragged.bounds.size) && NSEqualSizes(image.size,dragged.bounds.size),@"Space drag component and image retain the row's point dimensions");
      dragged.frame=NSMakeRect(0,92,300,RadiusSpaceRowHeight);
      Check(dragItem.imageComponents.firstObject.frame.size.width==width.doubleValue,@"Reflow or resizing cannot shrink an in-flight row preview");
    }
    Check(![dragged moveBy:-1] && [dragged moveBy:1] && [reordered isEqual:@[@"b",@"a",@"c"]],@"Accessible reorder respects boundaries and moves one slot");
    SpaceDropProbe* drop=[SpaceDropProbe new];drop.draggingSource=dragged;drop.draggingPasteboard=[NSPasteboard pasteboardWithUniqueName];
    [drop.draggingPasteboard setString:@"a" forType:RadiusSpaceDragType];reorderList.insertion=3;
    Check([reorderList performDragOperation:(id<NSDraggingInfo>)drop] && [reordered isEqual:@[@"b",@"c",@"a"]],@"Dropping past the last row clamps to the final slot");
    Check([reorderList.spaceIds isEqual:@[@"b",@"c",@"a"]],@"Accepted order is retained before the asynchronous model acknowledgement");
    dragged.alphaValue=0;dragged.spaceDragging=YES;dragged.highlighted=YES;
    // Cleanup does not inspect the session; the probe exercises the real callback.
    [dragged draggingSession:(NSDraggingSession*)[NSObject new] endedAtPoint:NSZeroPoint operation:NSDragOperationMove];
    Check([reorderList.spaceIds isEqual:@[@"b",@"c",@"a"]] && dragged.alphaValue==1 && !dragged.spaceDragging && !dragged.highlighted,@"End-of-drag cleanup cannot snap back to the old order");
    dragged.frame=NSMakeRect(0,92,400,44);
    NSPoint press=[reorderList convertPoint:NSMakePoint(100,99) toView:nil];
    NSEvent* pressEvent=[NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:press modifierFlags:0 timestamp:0 windowNumber:0 context:nil eventNumber:0 clickCount:1 pressure:1];
    [dragged mouseDown:pressEvent];
    Check(fabs(dragged.spaceGrabOffset-7)<0.001,@"Grab offset is measured in the flipped list, not button coordinates");
    dragged.frame=NSMakeRect(0,4,400,44);
    drop.draggingLocation=[reorderList convertPoint:NSMakePoint(100,99-22.1) toView:nil];
    [reorderList draggingUpdated:(id<NSDraggingInfo>)drop];
    Check(reorderList.insertion==1,@"Reflowing the source cannot change the original grab offset or jump the destination");
    dragged.spaceGrabOffset=22;drop.draggingLocation=[reorderList convertPoint:NSMakePoint(200,26) toView:nil];
    [reorderList draggingUpdated:(id<NSDraggingInfo>)drop];
    Check(reorderList.insertion==0,@"Reverse travel previews the first slot");
    [reorderList draggingExited:(id<NSDraggingInfo>)drop];
    Check(reorderList.insertion==-1 && [reorderList.spaceIds isEqual:@[@"b",@"c",@"a"]],@"Leaving the list cancels presentation without committing an order");
    reorderList.insertion=0;
    Check([reorderList performDragOperation:(id<NSDraggingInfo>)drop] && [reordered isEqual:@[@"a",@"b",@"c"]],@"Upward drop preserves sibling order");
    reordered=nil;reorderList.insertion=0;
    Check([reorderList performDragOperation:(id<NSDraggingInfo>)drop] && reordered==nil,@"Dropping in the same slot emits no redundant persistence action");
    reorderList.insertion=1;[drop.draggingPasteboard setString:@"stale" forType:RadiusSpaceDragType];
    Check(![reorderList performDragOperation:(id<NSDraggingInfo>)drop],@"Stale drags cannot mutate the list");
    [drop.draggingPasteboard releaseGlobally];
    NSString* fixturePath=[[[NSString stringWithUTF8String:__FILE__] stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"../preview/fixture.json"];
    NSMutableDictionary* appearanceFixture=[NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:fixturePath] options:NSJSONReadingMutableContainers error:nil];
    appearanceFixture[@"selectedPaneId"]=@"appearance";
    PreferencesWindowController* appearanceController=[PreferencesWindowController new];
    [appearanceController updateWithSnapshotJson:JsonString(appearanceFixture)];
    NSSegmentedControl* persistentPicker=appearanceController.appearancePicker;
    NSArray* persistentRows=appearanceController.paneContainer.subviews.copy;
    appearanceFixture[@"appearance"]=@"dark";appearanceFixture[@"resolvedAppearance"]=@"dark";
    for(NSMutableDictionary* row in appearanceFixture[@"panes"][@"appearance"][@"rows"]) if([row[@"id"] isEqual:@"theme-preference"]) {
      row[@"value"]=@"Dark";for(NSMutableDictionary* option in row[@"segmentOptions"]) option[@"selected"]=@([option[@"id"] isEqual:@"dark"]);
    }
    [appearanceController updateWithSnapshotJson:JsonString(appearanceFixture)];
    Check(persistentPicker && appearanceController.appearancePicker==persistentPicker && [persistentRows isEqual:appearanceController.paneContainer.subviews] && persistentPicker.selectedSegment==2,@"Theme acknowledgement preserves the live control and row hierarchy while updating selection");
    NSMutableArray* appearanceRows=appearanceFixture[@"panes"][@"appearance"][@"rows"];
    [appearanceRows addObject:[@{@"id":@"new-row",@"label":@"New setting",@"value":@"Available"} mutableCopy]];
    [appearanceController updateWithSnapshotJson:JsonString(appearanceFixture)];
    Check(appearanceController.appearancePicker!=persistentPicker && Label(appearanceController.paneContainer,@"New setting")!=nil,@"Structural settings changes still rebuild the Appearance pane");
    { // Exercise the real icon detail route, browsing, application, and refresh.
    NSMutableArray* appIcons=appearanceFixture[@"panes"][@"appearance"][@"tabs"][@"appIconOptions"];
    NSString* assetsRoot=[[[fixturePath stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"../../../assets"] stringByStandardizingPath];
    for (NSMutableDictionary* icon in appIcons) icon[@"imagePath"]=[assetsRoot stringByAppendingPathComponent:[icon[@"imagePath"] substringFromIndex:8]];
    [appearanceController updateWithSnapshotJson:JsonString(appearanceFixture)];
    [appearanceController openAppIcons:nil];
    RadiusSettingsAppIconPicker* iconPicker=appearanceController.appIconPicker;
    Check(iconPicker && iconPicker.options.count==4 && [iconPicker.previewId isEqual:@"powder"] && iconPicker.chooseButton.enabled,@"Only four approved icons are offered; a retired icon is not silently selected");
    for (RadiusSettingsAppIconTile* tile in iconPicker.tiles) Check(tile.image!=nil,@"Every bundled icon loads");
    capturedSettingsAction=nil;
    [iconPicker browseIndex:1 animated:NO];
    Check(capturedSettingsAction==nil && [iconPicker.previewId isEqual:@"cobalt"] && iconPicker.chooseButton.enabled,@"Browsing previews artwork without changing the preference");
    [iconPicker.chooseButton performClick:nil];
    NSDictionary* iconAction=ParseSnapshotJson(capturedSettingsAction);
    Check([iconAction[@"type"] isEqual:@"update-preference"] && [iconAction[@"key"] isEqual:@"appIcon"] && [iconAction[@"value"] isEqual:@"cobalt"],@"Choose dispatches the real icon preference action");
    for (NSMutableDictionary* icon in appIcons) icon[@"selected"]=@([icon[@"id"] isEqual:@"cobalt"]);
    [appearanceController updateWithSnapshotJson:JsonString(appearanceFixture)];
    Check(appearanceController.appIconPicker==iconPicker && !iconPicker.chooseButton.enabled && [iconPicker.chooseButton.title isEqual:@"In the Dock"],@"Preference acknowledgement retains the carousel and updates Dock status");
    [appearanceController settingsGoBack:nil]; Check(!appearanceController.showingAppIcons && !appearanceController.appIconPicker,@"Back returns to Appearance");
    [appearanceController settingsGoForward:nil]; Check([appearanceController.appIconPicker.previewId isEqual:@"cobalt"],@"Forward restores the previewed icon");
    iconPicker=appearanceController.appIconPicker;
    [iconPicker browseIndex:-1 animated:NO]; Check([iconPicker.previewId isEqual:@"powder"],@"Carousel clamps its first icon");
    [iconPicker browseIndex:100 animated:NO]; Check([iconPicker.previewId isEqual:@"glacier"],@"Carousel clamps its last icon");
    [iconPicker browseIndex:1 animated:NO]; capturedSettingsAction=nil;
    [iconPicker beginGesture]; [iconPicker trackDelta:-[iconPicker iconStride]*0.25];
    Check(fabs(iconPicker.position-1.25)<0.001 && !iconPicker.chooseButton.enabled && capturedSettingsAction==nil,@"Every fractional swipe delta moves the gallery immediately without applying an icon");
    CGFloat quarterWidth=iconPicker.tiles[1].frame.size.width;
    [iconPicker trackDelta:-[iconPicker iconStride]*0.25];
    Check(fabs(iconPicker.position-1.5)<0.001 && iconPicker.tiles[1].frame.size.width<quarterWidth,@"Scale and perspective change continuously between icons");
    CGFloat swipePosition=iconPicker.position;
    [appearanceController updateWithSnapshotJson:JsonString(appearanceFixture)];
    Check(iconPicker==appearanceController.appIconPicker && iconPicker.position==swipePosition && iconPicker.trackingGesture,@"Snapshot refresh preserves an active gesture");
    [iconPicker endGesture];
    Check(iconPicker.position==swipePosition && iconPicker.settling,@"Release begins settling from the exact gesture position");
    iconPicker.settleStart=CACurrentMediaTime()-RadiusAppIconSettleDuration/2;
    [iconPicker advanceSettlementAtTime:CACurrentMediaTime()];
    Check(iconPicker.position>swipePosition && iconPicker.position<2,@"Settle advances through intermediate frames");
    CGFloat interrupted=iconPicker.position;
    [iconPicker beginGesture]; Check(!iconPicker.settling && fabs(iconPicker.position-interrupted)<0.1,@"A fresh gesture interrupts settlement without jumping to its destination");
    [iconPicker trackDelta:10000]; Check(iconPicker.position<0 && iconPicker.position>=-0.28,@"Leading edge rubber-band stays bounded");
    [iconPicker endGesture]; [iconPicker advanceSettlementAtTime:iconPicker.settleStart+1];
    Check(iconPicker.position==0 && !iconPicker.settling,@"Leading edge settles exactly on Powder");
    [iconPicker beginGesture]; [iconPicker trackDelta:-10000]; Check(iconPicker.position>3 && iconPicker.position<=3.28001,@"Trailing edge rubber-band stays bounded");
    [iconPicker endGesture]; [iconPicker advanceSettlementAtTime:iconPicker.settleStart+1];
    Check(iconPicker.position==3 && [iconPicker.previewId isEqual:@"glacier"],@"Trailing edge settles exactly on Glacier");
    [iconPicker browseIndex:0 animated:NO]; [iconPicker browseIndex:2 animated:YES];
    [iconPicker viewWillMoveToWindow:nil];
    Check(!iconPicker.frameLink && !iconPicker.frameTimer && !iconPicker.settling,@"Leaving the picker tears down animation drivers");
    [iconPicker browseIndex:0 animated:NO];
    RadiusAppIconScrollEvent* wheel=[RadiusAppIconScrollEvent new]; wheel.testPhase=NSEventPhaseBegan; wheel.testDelta=-15;
    [iconPicker scrollWheel:wheel]; CGFloat firstDelta=iconPicker.position;
    Check(firstDelta>0 && firstDelta<1,@"Small precise scroll events are never held behind a threshold");
    wheel.testPhase=NSEventPhaseChanged; wheel.testDelta=-20; [iconPicker scrollWheel:wheel];
    Check(iconPicker.position>firstDelta,@"Subsequent precise deltas advance continuously");
    wheel.testPhase=NSEventPhaseEnded; wheel.testDelta=0; [iconPicker scrollWheel:wheel];
    wheel.testPhase=NSEventPhaseNone; wheel.testMomentum=NSEventPhaseBegan; wheel.testDelta=-20; [iconPicker scrollWheel:wheel];
    Check(iconPicker.trackingGesture && !iconPicker.settling,@"Native momentum takes ownership from finger release");
    wheel.testMomentum=NSEventPhaseEnded; wheel.testDelta=0; [iconPicker scrollWheel:wheel];
    [iconPicker advanceSettlementAtTime:iconPicker.settleStart+1];
    Check(!iconPicker.trackingGesture && !iconPicker.settling,@"Momentum termination settles without leaving animation running");
    if (argc>2 && strcmp(argv[1],"--app-icon-motion")==0) {
      const char* displayId=getenv("CODEX_VIRTUAL_DISPLAY_ID"); Check(displayId!=nullptr,@"Motion probe requires a leased virtual display");
      NSScreen* display=nil; for (NSScreen* candidate in NSScreen.screens) if ([candidate.deviceDescription[@"NSScreenNumber"] unsignedIntValue]==strtoul(displayId,nullptr,10)) display=candidate;
      Check(display!=nil,@"Motion probe finds its leased display");
      NSWindow* window=appearanceController.window;
      [window setFrameOrigin:NSMakePoint(NSMinX(display.frame)+40,NSMaxY(display.frame)-window.frame.size.height-40)];
      Check(NSContainsRect(display.frame,window.frame),@"Motion window fits wholly on the virtual display");
      RadiusAppIconMotionProbe* probe=[[RadiusAppIconMotionProbe alloc] initWithFrame:iconPicker.frame]; probe.options=iconPicker.options; probe.samples=[NSMutableArray array];
      [iconPicker removeFromSuperview]; [appearanceController.paneContainer addSubview:probe]; [window orderFront:nil];
      NSDate* warmup=[NSDate dateWithTimeIntervalSinceNow:0.15]; while (warmup.timeIntervalSinceNow>0) [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.005]];
      [probe browseIndex:0 animated:NO]; [probe browseIndex:1 animated:YES];
      NSDate* deadline=[NSDate dateWithTimeIntervalSinceNow:1]; while (probe.settling && deadline.timeIntervalSinceNow>0) [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.005]];
      Check(probe.samples.count>=12 && probe.position==1 && !probe.settling,@"Live display-synced settlement produces intermediate frames and finishes exactly");
      CGFloat previous=-1; for (NSDictionary* sample in probe.samples) { CGFloat position=[sample[@"position"] doubleValue]; Check(position>=previous && position<=1,@"Live settlement moves monotonically without overshoot"); previous=position; }
      NSData* samples=[NSJSONSerialization dataWithJSONObject:probe.samples options:NSJSONWritingPrettyPrinted error:nil]; [samples writeToFile:[NSString stringWithUTF8String:argv[2]] atomically:YES];
      NSLog(@"App icon motion: %lu display-synced frames",(unsigned long)probe.samples.count); [window orderOut:nil]; [probe removeFromSuperview];
    }
    }
    // Exercise the production Sync renderer with a fixture, without account or key access.
    NSString* syncFixturePath = [[NSString stringWithUTF8String:__FILE__].stringByDeletingLastPathComponent stringByAppendingPathComponent:@"../preview/fixture.json"];
    NSMutableDictionary* syncFixture = [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfFile:syncFixturePath] options:NSJSONReadingMutableContainers error:nil];
    Check(syncFixture != nil,@"Sync fixture loads");
    PreferencesWindowController* syncController = [[PreferencesWindowController alloc] init];
    syncController.snapshot = syncFixture;
    [syncController rebuildToolbar]; [syncController selectPane:@"sync" emitAction:YES];
    NSButton* startSync = nil;
    for (NSView* view in Descendants(syncController.paneContainer)) if ([view isKindOfClass:NSButton.class] && [[(NSButton*)view title] isEqual:@"Turn On Sync"]) startSync = (NSButton*)view;
    Check(startSync && [objc_getAssociatedObject(startSync,kActionPayloadKey)[@"operation"] isEqual:@"create"],@"Sync hero starts the real recovery-file setup action");
    if (argc > 2 && strcmp(argv[1], "--sync-artifacts") == 0) {
      NSString* folder = [NSString stringWithUTF8String:argv[2]];
      [NSFileManager.defaultManager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:nil];
      [syncController.window.contentView layoutSubtreeIfNeeded];
      NSView* view = syncController.window.contentView;
      NSBitmapImageRep* rep = [view bitmapImageRepForCachingDisplayInRect:view.bounds];
      [view cacheDisplayInRect:view.bounds toBitmapImageRep:rep];
      [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:[folder stringByAppendingPathComponent:@"sync-off.png"] atomically:YES];
    }
    NSMutableDictionary* syncState = syncFixture[@"panes"][@"sync"][@"sync"];
    syncState[@"configured"] = @YES; syncState[@"enabled"] = @YES;
    [syncController rebuildPaneContent];
    if (argc > 2 && strcmp(argv[1], "--sync-artifacts") == 0) SaveSettingsArtifact(syncController.paneContainer,[[NSString stringWithUTF8String:argv[2]] stringByAppendingPathComponent:@"sync-on.png"]);
    NSButton* whatSyncs = nil;
    for (NSView* view in Descendants(syncController.paneContainer)) if ([view isKindOfClass:NSButton.class] && [[(NSButton*)view title] isEqual:@"What Syncs"]) whatSyncs = (NSButton*)view;
    Check(whatSyncs != nil,@"Configured sync exposes What Syncs");
    [NSApp sendAction:whatSyncs.action to:whatSyncs.target from:whatSyncs];
    if (argc > 2 && strcmp(argv[1], "--sync-artifacts") == 0) SaveSettingsArtifact(syncController.paneContainer,[[NSString stringWithUTF8String:argv[2]] stringByAppendingPathComponent:@"sync-categories.png"]);
    NSUInteger syncToggles = 0;
    for (NSView* view in Descendants(syncController.paneContainer)) if ([view isKindOfClass:NSSwitch.class]) syncToggles++;
    Check(syncToggles == 3 && [syncController.syncDetail isEqual:@"categories"],@"What Syncs exposes all three real categories");
    [NSApp sendEvent:SettingsNavigationKey(syncController.window,@"[")];
    Check(!syncController.syncDetail.length,@"Back returns from sync details to device overview");
    [NSApp sendEvent:SettingsNavigationKey(syncController.window,@"]")];
    Check([syncController.syncDetail isEqual:@"categories"],@"Forward restores sync detail route");
    syncState[@"busy"] = @YES; [syncController rebuildPaneContent];
    for (NSView* view in Descendants(syncController.paneContainer)) if ([view isKindOfClass:NSSwitch.class]) Check(![(NSSwitch*)view isEnabled],@"Pending sync actions cannot be duplicated by toggles");
    syncState[@"busy"] = @NO;
    for (NSString* detail in @[@"profiles",@"tabs"]) { [syncController visitSettingsRoute:@{@"paneId":@"sync",@"syncDetail":detail}]; Check([syncController.syncDetail isEqual:detail],@"Sync detail routes render"); }
    syncState[@"signedIn"] = @NO; [syncController rebuildPaneContent];
    Check(!syncController.syncDetail.length,@"Sign-out normalizes a sync detail back to setup");
    NSButton* signInSync = nil;
    for (NSView* view in Descendants(syncController.paneContainer)) if ([view isKindOfClass:NSButton.class] && [[(NSButton*)view title] isEqual:@"Sign In to Sync"]) signInSync = (NSButton*)view;
    Check(signInSync && [objc_getAssociatedObject(signInSync,kActionPayloadKey)[@"type"] isEqual:@"connect-workos-auth"],@"Signed-out Sync opens the actual Radius sign-in flow");
    NSLog(@"PASS: native settings navigation, filtering, reading order, captions, actions, privacy, appearance and menu keyboard/lifecycle contracts");

    // Optional preview runs only on a leased virtual display. Never presents on
    // a physical display or activates the user's running browser.
    const char* displayId = getenv("CODEX_VIRTUAL_DISPLAY_ID");
    if (argc > 1 && strcmp(argv[1], "--preview") == 0) {
      Check(displayId != NULL, @"Preview requires virtual-display-run");
      NSScreen* screen = nil;
      for (NSScreen* candidate in NSScreen.screens) {
        if ([candidate.deviceDescription[@"NSScreenNumber"] unsignedIntValue] == (unsigned int)strtoul(displayId, NULL, 10)) screen = candidate;
      }
      Check(screen != nil, @"Virtual display is available");
      // A realistic account fixture makes top-edge comparisons repeatable.
      NSMutableDictionary* account = [panes[@"account"] mutableCopy];
      account[@"fields"] = @[
        @{@"id" : @"name",
          @"label" : @"Name",
          @"value" : @"Radius Dev",
          @"actionPayload" : @{@"type" : @"disconnect-workos-auth"}},
        @{@"id" : @"email", @"label" : @"Email", @"value" : @"dev@radius.local"}
      ];
      account[@"rows"] = @[
        @{@"id" : @"appearance-header", @"kind" : @"section-header", @"label" : @"Appearance"},
        @{@"id" : @"theme-preference",
          @"label" : @"Appearance",
          @"value" : @"Light",
          @"menuOptions" : @[
            @{@"id" : @"light",
              @"label" : @"Light",
              @"selected" : @YES,
              @"actionPayload" : payload},
            @{@"id" : @"dark", @"label" : @"Dark", @"actionPayload" : payload},
            @{@"id" : @"system", @"label" : @"System", @"actionPayload" : payload}
          ]}
      ];
      panes[@"account"] = account;
      [c selectPane:@"account" emitAction:NO];
      c.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
      [c.window setFrameOrigin:NSMakePoint(NSMinX(screen.frame) + 40, NSMaxY(screen.frame) - c.window.frame.size.height - 40)];
      Check(NSContainsRect(screen.frame, c.window.frame), @"Preview stays inside the leased display");
      [c.window orderFront:nil];
      [NSApp run];
    }
  }
}

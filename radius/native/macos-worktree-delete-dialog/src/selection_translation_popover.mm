#import <AppKit/AppKit.h>
#include <node_api.h>
#include <cmath>
#include <string>

// A transient AppKit surface, not a sheet or a window-sized hit-test scrim.
// Keep the callback alive through offer -> loading -> result -> dismissal.
@interface RadiusSelectionTranslationPopover : NSObject <NSPopoverDelegate>
@property(nonatomic, strong) NSPopover* popover;
@property(nonatomic, strong) NSTextField* heading;
@property(nonatomic, strong) NSTextView* text;
@property(nonatomic, strong) NSScrollView* scroll;
@property(nonatomic, strong) NSButton* cancel;
@property(nonatomic, strong) id scrollMonitor;
@property(nonatomic, copy) NSString* identifier;
@property(nonatomic, assign) napi_env env;
@property(nonatomic, assign) napi_ref callback;
- (void)emit:(NSString*)action;
- (void)dismiss:(id)sender;
- (void)finish;
- (void)fitContent;
@end

static NSMutableDictionary<NSString*, RadiusSelectionTranslationPopover*>* TranslationPopovers;

@implementation RadiusSelectionTranslationPopover
- (void)fitContent {
  // Measure with the same native fonts/container used to draw the result.
  // Short results shrink in both axes; long results wrap and scroll instead
  // of growing into a document-sized sheet.
  constexpr CGFloat padding = 16;
  constexpr CGFloat minWidth = 260;
  constexpr CGFloat maxWidth = 360;
  constexpr CGFloat maxTextHeight = 240;
  CGFloat titleWidth = [self.heading.stringValue sizeWithAttributes:@{NSFontAttributeName : self.heading.font}].width;
  CGFloat textWidth = [self.text.string sizeWithAttributes:@{NSFontAttributeName : self.text.font}].width;
  CGFloat width = ceil(MIN(maxWidth, MAX(minWidth, MAX(titleWidth, textWidth) + padding * 2 + 14)));
  CGFloat contentWidth = width - padding * 2;
  CGFloat titleHeight = ceil([self.heading.stringValue boundingRectWithSize:NSMakeSize(contentWidth, 60)
                                                                    options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
                                                                 attributes:@{NSFontAttributeName : self.heading.font}
                                                                    context:nil]
      .size.height);
  titleHeight = MAX(18, MIN(60, titleHeight));
  self.heading.frame = NSMakeRect(padding, 0, contentWidth, titleHeight);
  // Align with the label's content alignment edge, not its frame or cell
  // drawing rectangle (both include the borderless label's horizontal inset).
  CGFloat leadingInset = self.heading.alignmentRectInsets.left;
  self.text.textContainerInset = NSMakeSize(leadingInset, 4);
  // Always reserve the scrollbar gutter so enabling it cannot change wrapping.
  CGFloat documentWidth = contentWidth - 15;
  self.text.textContainer.containerSize = NSMakeSize(documentWidth - leadingInset * 2, CGFLOAT_MAX);
  [self.text.layoutManager ensureLayoutForTextContainer:self.text.textContainer];
  CGFloat documentHeight = ceil([self.text.layoutManager usedRectForTextContainer:self.text.textContainer].size.height) + 8;
  CGFloat textHeight = MAX(26, MIN(maxTextHeight, documentHeight));
  CGFloat height = padding + titleHeight + 10 + textHeight + 12 + 28 + padding;
  self.popover.contentViewController.view.frame = NSMakeRect(0, 0, width, height);
  self.heading.frame = NSMakeRect(padding, height - padding - titleHeight, contentWidth, titleHeight);
  self.scroll.frame = NSMakeRect(padding, padding + 28 + 12, contentWidth, textHeight);
  self.scroll.hasVerticalScroller = documentHeight > maxTextHeight;
  self.text.frame = NSMakeRect(0, 0, documentWidth, MAX(textHeight, documentHeight));
  self.cancel.frame = NSMakeRect(width - padding - 78, padding, 78, 28);
  self.popover.contentSize = NSMakeSize(width, height);
}
- (void)emit:(NSString*)action {
  if (!self.callback) return;
  napi_handle_scope scope;
  if (napi_open_handle_scope(self.env, &scope) != napi_ok) return;
  napi_value fn, receiver, value, result;
  napi_get_reference_value(self.env, self.callback, &fn);
  napi_get_undefined(self.env, &receiver);
  napi_create_string_utf8(self.env, action.UTF8String, NAPI_AUTO_LENGTH, &value);
  napi_call_function(self.env, receiver, fn, 1, &value, &result);
  napi_close_handle_scope(self.env, scope);
}
- (void)dismiss:(id)sender {
  [self.popover close];
  [self finish];
}
- (void)popoverDidClose:(NSNotification*)notification {
  [self finish];
}
- (void)finish {
  if (self.scrollMonitor) {
    [NSEvent removeMonitor:self.scrollMonitor];
    self.scrollMonitor = nil;
  }
  if (!self.callback) return;
  // Remove ownership before JS runs: its cleanup may call hide reentrantly.
  [TranslationPopovers removeObjectForKey:self.identifier];
  [self emit:@"dismiss"];
  napi_delete_reference(self.env, self.callback);
  self.callback = nullptr;
}
@end

namespace {
NSString* ReadString(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length > 65536) return nil;
  std::string bytes(length + 1, '\0');
  if (napi_get_value_string_utf8(env, value, bytes.data(), bytes.size(), &length) != napi_ok) return nil;
  return [[NSString alloc] initWithBytes:bytes.data() length:length encoding:NSUTF8StringEncoding];
}
NSDictionary* ReadPayload(napi_env env, napi_value value) {
  NSData* data = [ReadString(env, value) dataUsingEncoding:NSUTF8StringEncoding];
  id parsed = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
  return [parsed isKindOfClass:NSDictionary.class] ? parsed : nil;
}
NSString* Text(NSDictionary* payload, NSString* key) {
  return [payload[key] isKindOfClass:NSString.class] ? payload[key] : @"";
}
napi_value Boolean(napi_env env, bool value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

napi_value Show(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value args[4];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 4 || !NSThread.isMainThread) return Boolean(env, false);
  NSString* identifier = ReadString(env, args[0]);
  NSDictionary* payload = ReadPayload(env, args[2]);
  napi_valuetype callbackType;
  napi_typeof(env, args[3], &callbackType);
  void* bytes = nullptr;
  size_t length = 0;
  if (!identifier.length || !payload || callbackType != napi_function ||
      napi_get_buffer_info(env, args[1], &bytes, &length) != napi_ok || length != sizeof(NSView*)) return Boolean(env, false);
  void* pointer = nullptr;
  memcpy(&pointer, bytes, sizeof(pointer));
  NSView* source = (__bridge NSView*)pointer;
  NSView* view = source.window.contentView;
  if (!view || !source.window.visible) return Boolean(env, false);
  NSDictionary* bounds = payload[@"anchor"];
  if (![bounds isKindOfClass:NSDictionary.class]) return Boolean(env, false);
  for (NSString* key in @[ @"x", @"y", @"width", @"height" ]) {
    if (![bounds[key] isKindOfClass:NSNumber.class] || !std::isfinite([bounds[key] doubleValue])) return Boolean(env, false);
  }
  CGFloat x = [bounds[@"x"] doubleValue], y = [bounds[@"y"] doubleValue];
  CGFloat width = [bounds[@"width"] doubleValue], height = [bounds[@"height"] doubleValue];
  if (width <= 0 || height <= 0) return Boolean(env, false);
  NSRect anchor = NSIntersectionRect(view.bounds, NSMakeRect(x, view.isFlipped ? y : NSHeight(view.bounds) - y - height, width, height));
  if (NSIsEmptyRect(anchor)) return Boolean(env, false);
  if (!TranslationPopovers) TranslationPopovers = [NSMutableDictionary dictionary];
  [TranslationPopovers[identifier] dismiss:nil];
  RadiusSelectionTranslationPopover* controller = [RadiusSelectionTranslationPopover new];
  controller.env = env;
  controller.identifier = identifier;
  napi_ref callback;
  if (napi_create_reference(env, args[3], 1, &callback) != napi_ok) return Boolean(env, false);
  controller.callback = callback;
  controller.popover = [NSPopover new];
  controller.popover.delegate = controller;
  controller.popover.behavior = NSPopoverBehaviorTransient;
  // NSPopover has no public duration control. Avoid its uninterruptible
  // default animation; present immediately, including under Reduced Motion.
  controller.popover.animates = NO;
  controller.popover.appearance = source.window.effectiveAppearance;
  NSViewController* vc = [NSViewController new];
  NSView* root = [[NSView alloc] initWithFrame:NSZeroRect];
  vc.view = root;
  controller.popover.contentViewController = vc;
  controller.heading = [NSTextField wrappingLabelWithString:Text(payload, @"title")];
  controller.heading.font = [NSFont boldSystemFontOfSize:14];
  [root addSubview:controller.heading];
  NSScrollView* scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(16, 58, 328, 160)];
  controller.scroll = scroll;
  scroll.hasVerticalScroller = YES;
  scroll.drawsBackground = NO;
  controller.text = [[NSTextView alloc] initWithFrame:NSMakeRect(0, 0, 310, 160)];
  controller.text.editable = NO;
  controller.text.selectable = YES;
  controller.text.drawsBackground = NO;
  controller.text.textColor = NSColor.labelColor;
  controller.text.font = [NSFont systemFontOfSize:13];
  // fitContent matches the heading cell's drawing inset. Do not add the
  // NSTextContainer's default five-point line-fragment padding on top.
  controller.text.textContainerInset = NSMakeSize(0, 4);
  controller.text.textContainer.lineFragmentPadding = 0;
  controller.text.verticallyResizable = YES;
  controller.text.horizontallyResizable = NO;
  controller.text.autoresizingMask = NSViewWidthSizable;
  controller.text.textContainer.widthTracksTextView = NO;
  controller.text.maxSize = NSMakeSize(CGFLOAT_MAX, CGFLOAT_MAX);
  controller.text.string = Text(payload, @"text");
  [controller.text setAccessibilityLabel:@"Selected text translation"];
  scroll.documentView = controller.text;
  [root addSubview:scroll];
  controller.cancel = [NSButton buttonWithTitle:@"Close" target:controller action:@selector(dismiss:)];
  controller.cancel.frame = NSMakeRect(246, 16, 98, 28);
  controller.cancel.keyEquivalent = @"\e";
  [root addSubview:controller.cancel];
  [controller fitContent];
  TranslationPopovers[identifier] = controller;
  __weak RadiusSelectionTranslationPopover* weak = controller;
  controller.scrollMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel
                                                                   handler:^NSEvent*(NSEvent* event) {
                                                                     RadiusSelectionTranslationPopover* live = weak;
                                                                     if (live && event.window != live.popover.contentViewController.view.window) [live dismiss:nil];
                                                                     return event;
                                                                   }];
  [controller.popover showRelativeToRect:anchor ofView:view preferredEdge:NSRectEdgeMaxY];
  if (!controller.popover.shown) {
    [controller finish];
    return Boolean(env, false);
  }
  return Boolean(env, true);
}
napi_value Update(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 2 || !NSThread.isMainThread) return Boolean(env, false);
  RadiusSelectionTranslationPopover* controller = TranslationPopovers[ReadString(env, args[0])];
  NSDictionary* payload = ReadPayload(env, args[1]);
  if (!controller || !payload || !controller.popover.shown) return Boolean(env, false);
  controller.heading.stringValue = Text(payload, @"title");
  controller.text.string = Text(payload, @"text");
  [controller fitContent];
  [controller.text scrollRangeToVisible:NSMakeRange(0, 0)];
  controller.cancel.title = @"Done";
  return Boolean(env, true);
}
napi_value Hide(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc != 1 || !NSThread.isMainThread) return Boolean(env, false);
  RadiusSelectionTranslationPopover* controller = TranslationPopovers[ReadString(env, args[0])];
  [controller dismiss:nil];
  return Boolean(env, controller != nil);
}
void Cleanup(void* data) {
  for (RadiusSelectionTranslationPopover* controller in [TranslationPopovers.allValues copy]) {
    if (controller.env != data) continue;
    if (controller.callback) napi_delete_reference(controller.env, controller.callback);
    controller.callback = nullptr;
    [controller dismiss:nil];
    [TranslationPopovers removeObjectForKey:controller.identifier];
  }
}
} // namespace

void RegisterSelectionTranslationPopover(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    {"showSelectionTranslationPopover", nullptr, Show, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"updateSelectionTranslationPopover", nullptr, Update, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"hideSelectionTranslationPopover", nullptr, Hide, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, 3, properties);
  napi_add_env_cleanup_hook(env, Cleanup, env);
}

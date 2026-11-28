// Native Liquid Glass for macOS 26+, as Pulse Explorer builds it: one sheet of
// NSGlassEffectView behind the web contents and a clear lens for the sidebar's
// selected row. Build with scripts/build-native.sh.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#include <node_api.h>

API_AVAILABLE(macos(26.0)) @interface PulseLens : NSGlassEffectView @end
@implementation PulseLens
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
@end
API_AVAILABLE(macos(26.0)) @interface PulseSheet : NSGlassEffectView @end
@implementation PulseSheet
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

static NSView *hostView(napi_env env, napi_value value) {
  void *data = nullptr; size_t length = 0; bool isBuffer = false;
  if (napi_is_buffer(env, value, &isBuffer) != napi_ok || !isBuffer) return nil;
  napi_get_buffer_info(env, value, &data, &length);
  if (length < sizeof(void *)) return nil;
  return (__bridge NSView *)*(void **)data;
}

template <typename T> static T *find(NSView *root, Class cls) {
  for (NSView *view in root.subviews) if ([view isKindOfClass:cls]) return (T *)view;
  return nil;
}

static napi_value result(napi_env env, bool ok) { napi_value out; napi_get_boolean(env, ok, &out); return out; }

// attach(handle, radius) -> boolean
static napi_value Attach(napi_env env, napi_callback_info info) {
  size_t argc = 2; napi_value argv[2]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 2) return result(env, false);
  if (@available(macOS 26.0, *)) {
    NSView *host = hostView(env, argv[0]);
    if (!host) return result(env, false);
    double radius = 16; napi_get_value_double(env, argv[1], &radius);
    if (!find<PulseSheet>(host, [PulseSheet class])) {
      PulseSheet *sheet = [[PulseSheet alloc] initWithFrame:host.bounds];
      sheet.style = NSGlassEffectViewStyleRegular;
      sheet.cornerRadius = radius;
      sheet.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
      [host addSubview:sheet positioned:NSWindowBelow relativeTo:nil];
    }
    host.window.opaque = NO;
    host.window.backgroundColor = NSColor.clearColor;
    host.window.hasShadow = NO;
    [host.window invalidateShadow];
    return result(env, true);
  }
  return result(env, false);
}

// lens(handle, x, y, width, height, radius, animated): top-left points; width 0 hides it
static napi_value Lens(napi_env env, napi_callback_info info) {
  size_t argc = 7; napi_value argv[7]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 7) return result(env, false);
  if (@available(macOS 26.0, *)) {
    NSView *host = hostView(env, argv[0]);
    if (!host) return result(env, false);
    double n[5]; for (int i = 0; i < 5; i++) if (napi_get_value_double(env, argv[i + 1], &n[i]) != napi_ok) return result(env, false);
    bool animated = false; napi_get_value_bool(env, argv[6], &animated);
    PulseSheet *sheet = find<PulseSheet>(host, [PulseSheet class]);
    if (!sheet) return result(env, false);
    PulseLens *lens = find<PulseLens>(host, [PulseLens class]);
    if (!lens) {
      lens = [[PulseLens alloc] initWithFrame:NSZeroRect];
      lens.style = NSGlassEffectViewStyleClear;
      lens.hidden = YES;
      [host addSubview:lens positioned:NSWindowAbove relativeTo:sheet];
    }
    if (n[2] <= 0) { lens.hidden = YES; return result(env, true); }
    lens.cornerRadius = n[4];
    CGFloat y = host.isFlipped ? n[1] : host.bounds.size.height - n[1] - n[3];
    NSRect frame = NSMakeRect(n[0], y, n[2], n[3]);
    lens.autoresizingMask = host.isFlipped ? NSViewMaxYMargin : NSViewMinYMargin;
    if (lens.hidden || !animated) { lens.hidden = NO; lens.frame = frame; }
    else [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
      context.duration = 0.22;
      context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
      lens.animator.frame = frame;
    }];
    return result(env, true);
  }
  return result(env, false);
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "attach", NAPI_AUTO_LENGTH, Attach, nullptr, &fn); napi_set_named_property(env, exports, "attach", fn);
  napi_create_function(env, "lens", NAPI_AUTO_LENGTH, Lens, nullptr, &fn); napi_set_named_property(env, exports, "lens", fn);
  return exports;
}

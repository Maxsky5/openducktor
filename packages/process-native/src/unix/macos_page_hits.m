// Limits the pointer area of browser page views on macOS.
//
// A browser page view can be larger than its panel slot, so the user can pan a 1280 px page in a
// narrow panel. Electron clips the drawing of the page through a layer mask of its container, but
// AppKit routes each pointer event to the frontmost NSView whose frame holds the point, and
// Chromium's NSView host has no clip on macOS (`NativeViewHostMac::InstallClip` is not
// implemented). So the page would also take the clicks over the rest of the window.
//
// This file hooks `hitTest:` of the class of the window content view. At a point outside the
// visible part of a page view, the hook skips that page view, and every other page view that
// hides the point, and asks the views below, as if the pages did not cover the point. Chromium's
// `RenderWidgetHostViewCocoa` asks the same `hitTest:` before it takes a pointer event, so a hover
// or a scroll outside the visible part also goes to the view below.
//
// The hook replaces the method of the class, and does not change the class of the view. Key-value
// observing gives an observed view a subclass of its class, and that subclass inherits the hook,
// so an observer that comes before or after the hook keeps it.

#import <AppKit/AppKit.h>
#import <objc/runtime.h>

#include "macos_page_hits.h"

typedef NSView* (*HitTestImp)(NSView*, SEL, NSPoint);

// The key of the page clips of a content view: NSValue rects, a page frame and then its visible
// part, from the top-left corner of the content view.
static const void* const kPageClipsKey = &kPageClipsKey;

// The key that marks a class whose `hitTest:` has the hook.
static const void* const kHookedKey = &kHookedKey;

static NSRect FromTopLeft(NSView* contentView, NSRect rect) {
  if (contentView.isFlipped) return rect;
  return NSMakeRect(rect.origin.x, NSHeight(contentView.bounds) - NSMaxY(rect), NSWidth(rect),
                    NSHeight(rect));
}

// The direct subview of `contentView` that holds `view`, or nil.
static NSView* TopSubview(NSView* contentView, NSView* view) {
  NSView* top = view;
  while (top.superview != nil && top.superview != contentView) top = top.superview;
  return top.superview == contentView ? top : nil;
}

// True when `view` is a page view whose hidden part holds `point`, in content view coordinates.
static BOOL HidesPoint(NSView* contentView, NSArray<NSValue*>* clips, NSView* view,
                       NSPoint point) {
  NSRect frame = NSIntegralRect(view.frame);
  for (NSUInteger index = 0; index + 1 < clips.count; index += 2) {
    NSRect page = NSIntegralRect(FromTopLeft(contentView, clips[index].rectValue));
    if (!NSEqualRects(frame, page)) continue;
    return !NSPointInRect(point, FromTopLeft(contentView, clips[index + 1].rectValue));
  }
  return NO;
}

// The view that takes a pointer event at `point`, in the coordinates of the superview of
// `contentView`, when AppKit picked `hit`.
static NSView* ClipPageHit(NSView* contentView, NSView* hit, NSPoint point) {
  NSArray<NSValue*>* clips = objc_getAssociatedObject(contentView, kPageClipsKey);
  if (clips.count == 0 || hit == nil || hit == contentView) return hit;
  NSView* top = TopSubview(contentView, hit);
  NSPoint local = [contentView convertPoint:point fromView:contentView.superview];
  if (top == nil || !HidesPoint(contentView, clips, top, local)) return hit;

  // Ask the views below the page, front to back, and skip each page that also hides the point.
  NSArray<NSView*>* subviews = contentView.subviews;
  for (NSUInteger below = [subviews indexOfObjectIdenticalTo:top]; below > 0; below--) {
    NSView* view = subviews[below - 1];
    if (HidesPoint(contentView, clips, view, local)) continue;
    NSView* target = [view hitTest:local];
    if (target != nil) return target;
  }
  return contentView;
}

static BOOL IsHooked(Class viewClass) {
  for (Class current = viewClass; current != Nil; current = class_getSuperclass(current)) {
    if (objc_getAssociatedObject(current, kHookedKey) != nil) return YES;
  }
  return NO;
}

// Hooks `hitTest:` of the class of the content view once. `[view class]` is the class without
// the subclass of key-value observing, so the hook stays when the observers go.
static void HookHitTest(NSView* contentView) {
  Class viewClass = [contentView class];
  if (IsHooked(viewClass)) return;

  SEL selector = @selector(hitTest:);
  Method method = class_getInstanceMethod(viewClass, selector);
  HitTestImp original = (HitTestImp)method_getImplementation(method);
  IMP hook = imp_implementationWithBlock(^NSView*(NSView* view, NSPoint point) {
    return ClipPageHit(view, original(view, selector, point), point);
  });
  // A class that inherits `hitTest:` gets its own method, so the superclass keeps its method.
  if (!class_addMethod(viewClass, selector, hook, method_getTypeEncoding(method))) {
    method_setImplementation(method, hook);
  }
  objc_setAssociatedObject(viewClass, kHookedKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

int odt_set_page_hit_clips(const void* content_view, const double* rects, size_t clip_count) {
  if (![NSThread isMainThread]) return ODT_PAGE_HITS_NOT_MAIN_THREAD;
  id object = (__bridge id)content_view;
  if (![object isKindOfClass:[NSView class]]) return ODT_PAGE_HITS_NOT_A_VIEW;
  NSView* contentView = object;
  HookHitTest(contentView);

  NSMutableArray<NSValue*>* clips = [NSMutableArray arrayWithCapacity:clip_count * 2];
  for (size_t index = 0; index < clip_count * 2; index++) {
    const double* rect = rects + index * 4;
    [clips addObject:[NSValue valueWithRect:NSMakeRect(rect[0], rect[1], rect[2], rect[3])]];
  }
  objc_setAssociatedObject(contentView, kPageClipsKey, clips, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return ODT_PAGE_HITS_OK;
}

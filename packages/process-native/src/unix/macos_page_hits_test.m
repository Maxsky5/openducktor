// Tests `odt_set_page_hit_clips` with real AppKit views. `process-native.test.ts` compiles this
// file with `macos_page_hits.m` and runs it on macOS. It prints each failure and exits with 1.

#import <AppKit/AppKit.h>
#import <objc/runtime.h>

#include "macos_page_hits.h"

static int failures = 0;

static void Check(BOOL condition, NSString* message) {
  if (condition) return;
  failures++;
  fprintf(stderr, "FAIL: %s\n", message.UTF8String);
}

// A view that tells its name in failure messages.
@interface NamedView : NSView
@property(copy) NSString* name;
@end

@implementation NamedView
- (NSString*)description {
  return self.name;
}
@end

// A content view class of its own for each window, so each test hooks a new class.
@interface ContentA : NamedView
@end
@implementation ContentA
@end
@interface ContentB : NamedView
@end
@implementation ContentB
@end
@interface ContentC : NamedView
@end
@implementation ContentC
@end

@interface Observer : NSObject
@end
@implementation Observer
- (void)observeValueForKeyPath:(NSString*)keyPath
                      ofObject:(id)object
                        change:(NSDictionary*)change
                       context:(void*)context {
}
@end

static NamedView* Named(Class viewClass, NSString* name, NSRect frame) {
  NamedView* view = [[viewClass alloc] initWithFrame:frame];
  view.name = name;
  return view;
}

// A rect from the top-left corner of a 1000 × 600 content view, in AppKit coordinates.
static NSRect TopLeft(CGFloat x, CGFloat y, CGFloat width, CGFloat height) {
  return NSMakeRect(x, 600 - y - height, width, height);
}

// A window: a root view that holds a content view, which holds the app view and the pages.
typedef struct {
  NSView* root;
  NamedView* content;
  NamedView* app;
} Window;

static Window MakeWindow(Class contentClass) {
  NSView* root = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 1000, 600)];
  NamedView* content = Named(contentClass, @"content", NSMakeRect(0, 0, 1000, 600));
  NamedView* app = Named([NamedView class], @"app", NSMakeRect(0, 0, 1000, 600));
  [root addSubview:content];
  [content addSubview:app];
  return (Window){root, content, app};
}

static NamedView* AddPage(Window window, NSString* name, NSRect topLeft) {
  NamedView* page = Named([NamedView class], name, TopLeft(topLeft.origin.x, topLeft.origin.y,
                                                         topLeft.size.width, topLeft.size.height));
  [window.content addSubview:page];
  return page;
}

static int SetClips(Window window, NSArray<NSValue*>* rects) {
  double values[64];
  for (NSUInteger index = 0; index < rects.count; index++) {
    NSRect rect = rects[index].rectValue;
    values[index * 4] = rect.origin.x;
    values[index * 4 + 1] = rect.origin.y;
    values[index * 4 + 2] = rect.size.width;
    values[index * 4 + 3] = rect.size.height;
  }
  return odt_set_page_hit_clips((__bridge const void*)window.content, values, rects.count / 2);
}

static NSValue* ClipRect(CGFloat x, CGFloat y, CGFloat width, CGFloat height) {
  return [NSValue valueWithRect:NSMakeRect(x, y, width, height)];
}

// The view that takes a click at a point from the top-left corner of the content view.
static NSView* HitAt(Window window, CGFloat x, CGFloat y) {
  return [window.content hitTest:NSMakePoint(x, 600 - y)];
}

static void ExpectHit(Window window, CGFloat x, CGFloat y, NSView* expected, NSString* label) {
  NSView* hit = HitAt(window, x, y);
  Check(hit == expected, [NSString stringWithFormat:@"%@: (%g, %g) hit %@, expected %@", label, x,
                                                    y, hit, expected]);
}

// A 1280 px page panned by 480 px in a right panel at x 500: the page frame starts at x -480.
static void TestOnePage(void) {
  Window window = MakeWindow([ContentA class]);
  NamedView* page = AddPage(window, @"page", NSMakeRect(-480, 0, 1280, 600));
  ExpectHit(window, 200, 300, page, @"before the clip");

  Check(SetClips(window, @[ ClipRect(-480, 0, 1280, 600), ClipRect(500, 0, 500, 600) ]) ==
            ODT_PAGE_HITS_OK,
        @"one page: set the clips");
  ExpectHit(window, 200, 300, window.app, @"one page, hidden part");
  ExpectHit(window, 700, 300, page, @"one page, visible part");

  Check(SetClips(window, @[]) == ODT_PAGE_HITS_OK, @"one page: clear the clips");
  ExpectHit(window, 200, 300, page, @"after the clear");
}

// A bottom page with a visible part at x 0 to 400 and y 300 to 600, below a right page with a
// visible part at x 500 to 1000. Both frames cover the app at x 450, y 450.
static void TestTwoPages(void) {
  Window window = MakeWindow([ContentB class]);
  NamedView* bottom = AddPage(window, @"bottom", NSMakeRect(0, 300, 1280, 300));
  NamedView* right = AddPage(window, @"right", NSMakeRect(-480, 0, 1280, 600));
  Check(SetClips(window,
                 @[
                   ClipRect(0, 300, 1280, 300), ClipRect(0, 300, 400, 300), ClipRect(-480, 0, 1280, 600),
                   ClipRect(500, 0, 500, 600)
                 ]) == ODT_PAGE_HITS_OK,
        @"two pages: set the clips");

  ExpectHit(window, 450, 450, window.app, @"hidden over hidden");
  ExpectHit(window, 200, 450, bottom, @"hidden over visible");
  ExpectHit(window, 700, 450, right, @"visible part of the top page");
  ExpectHit(window, 200, 100, window.app, @"hidden part of the top page only");
}

// Key-value observing gives the content view a subclass before and after the hook.
static void TestObservedContentView(void) {
  Window before = MakeWindow([ContentC class]);
  NamedView* beforePage = AddPage(before, @"page", NSMakeRect(-480, 0, 1280, 600));
  Observer* observer = [[Observer alloc] init];
  [before.content addObserver:observer forKeyPath:@"frame" options:0 context:NULL];
  Check([NSStringFromClass(object_getClass(before.content)) hasPrefix:@"NSKVONotifying_"],
        @"the observer gives the content view a subclass");
  Check(SetClips(before, @[ ClipRect(-480, 0, 1280, 600), ClipRect(500, 0, 500, 600) ]) ==
            ODT_PAGE_HITS_OK,
        @"observed before the hook: set the clips");
  ExpectHit(before, 200, 300, before.app, @"observed before the hook, hidden part");
  ExpectHit(before, 700, 300, beforePage, @"observed before the hook, visible part");
  [before.content removeObserver:observer forKeyPath:@"frame"];
  ExpectHit(before, 200, 300, before.app, @"after the observer goes, hidden part");

  // The ContentA class has the hook from the first test.
  Window after = MakeWindow([ContentA class]);
  NamedView* afterPage = AddPage(after, @"page", NSMakeRect(-480, 0, 1280, 600));
  Check(SetClips(after, @[ ClipRect(-480, 0, 1280, 600), ClipRect(500, 0, 500, 600) ]) ==
            ODT_PAGE_HITS_OK,
        @"observed after the hook: set the clips");
  [after.content addObserver:observer forKeyPath:@"frame" options:0 context:NULL];
  ExpectHit(after, 200, 300, after.app, @"observed after the hook, hidden part");
  ExpectHit(after, 700, 300, afterPage, @"observed after the hook, visible part");
  Check(SetClips(after, @[ ClipRect(-480, 0, 1280, 600), ClipRect(500, 0, 500, 600) ]) ==
            ODT_PAGE_HITS_OK,
        @"observed after the hook: set the clips again");
  ExpectHit(after, 200, 300, after.app, @"observed after the hook, set again");
  [after.content removeObserver:observer forKeyPath:@"frame"];
}

static void TestRefusals(void) {
  NSObject* notAView = [[NSObject alloc] init];
  Check(odt_set_page_hit_clips((__bridge const void*)notAView, NULL, 0) ==
            ODT_PAGE_HITS_NOT_A_VIEW,
        @"refuses an object that is not a view");

  Window window = MakeWindow([NamedView class]);
  // `dispatch_sync` can run its block on the calling thread, so the call runs on a new thread.
  __block int code = -1;
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  [NSThread detachNewThreadWithBlock:^{
    code = odt_set_page_hit_clips((__bridge const void*)window.content, NULL, 0);
    dispatch_semaphore_signal(done);
  }];
  dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
  Check(code == ODT_PAGE_HITS_NOT_MAIN_THREAD, @"refuses a call off the main thread");
}

int main(void) {
  @autoreleasepool {
    TestOnePage();
    TestTwoPages();
    TestObservedContentView();
    TestRefusals();
  }
  if (failures > 0) return 1;
  printf("page hit clips: all checks passed\n");
  return 0;
}

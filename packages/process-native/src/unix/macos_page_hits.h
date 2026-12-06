#ifndef ODT_MACOS_PAGE_HITS_H
#define ODT_MACOS_PAGE_HITS_H

#include <stddef.h>

enum {
  ODT_PAGE_HITS_OK = 0,
  ODT_PAGE_HITS_NOT_MAIN_THREAD = 1,
  ODT_PAGE_HITS_NOT_A_VIEW = 2,
};

// Sets the page clips of the content view of a window. `rects` holds `clip_count` pairs of
// rects, each `x, y, width, height` in device-independent pixels from the top-left corner of the
// content view: the frame of a page view, and then the part of it that the user sees. The content
// view sends a pointer event at a hidden part of a page to the views below that page. The first
// call hooks `hitTest:` of the class of the content view.
int odt_set_page_hit_clips(const void* content_view, const double* rects, size_t clip_count);

#endif

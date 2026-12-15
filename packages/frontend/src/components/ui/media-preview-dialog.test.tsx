import { afterEach, describe, expect, jest, mock, spyOn, test } from "bun:test";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { Activity, type ReactElement } from "react";
import { MediaPreviewDialog } from "./media-preview-dialog";
import { hasOpenModalDialog } from "./open-dialogs";

afterEach(() => {
  jest.useRealTimers();
});

const baseProps = {
  onOpenChange: () => {},
  title: "Screenshots",
  description: "Preview of the screenshots.",
};

function renderDuringExitAnimation(element: ReactElement) {
  const nativeGetComputedStyle = globalThis.getComputedStyle;
  const animation = spyOn(globalThis, "getComputedStyle").mockImplementation((element) => {
    const style = nativeGetComputedStyle(element);
    const slot = element.getAttribute("data-slot");
    if (slot !== "dialog-content" && slot !== "dialog-positioner") return style;
    // Happy DOM styles do not stay live when Radix changes data-state.
    return Object.create(style, {
      animationName: {
        get: () => (element.getAttribute("data-state") === "open" ? "modal-open" : "modal-close"),
      },
      getPropertyValue: { value: style.getPropertyValue.bind(style) },
    });
  });
  try {
    return render(element);
  } finally {
    // Radix retains the style object. Other tests must see the real global before any await.
    animation.mockRestore();
  }
}

describe("MediaPreviewDialog", () => {
  test.each(["blob:ready", "data:image/png;base64,AAAA"])(
    "shows prepared media immediately for %s",
    (src) => {
      const view = render(
        <MediaPreviewDialog
          {...baseProps}
          open
          media={[{ id: "ready", kind: "image", src, alt: "Ready image" }]}
          actions={<button type="button">Copy image</button>}
        />,
      );
      try {
        expect(view.getByRole("dialog").hasAttribute("aria-busy")).toBe(false);
        expect(view.getByRole("img", { name: "Ready image" })).toBeDefined();
        const action = view.getByRole("button", { name: "Copy image" });
        expect(action.closest('[data-slot="dialog-footer"]')).not.toBeNull();
        expect(action.parentElement?.className).toContain("justify-end");
      } finally {
        view.unmount();
      }
    },
  );

  test("waits for the active remote preview to load or fail and keeps a fast loader for 500 ms", () => {
    jest.useFakeTimers();
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          { id: "first", kind: "image", src: "https://example.invalid/first.png", alt: "First" },
          { id: "second", kind: "image", src: "https://example.invalid/second.png", alt: "Second" },
        ]}
      />,
    );
    try {
      expect(view.queryAllByRole("img").length).toBe(0);
      const first = view.getByRole("dialog").querySelector('img[alt="First"]');
      if (!first) throw new Error("Expected the pending active image.");
      fireEvent.load(first);
      expect(view.queryAllByRole("img").length).toBe(0);
      act(() => jest.advanceTimersByTime(499));
      expect(view.queryByRole("img", { name: "First" })).toBeNull();
      act(() => jest.advanceTimersByTime(1));
      expect(view.getByRole("img", { name: "First" })).toBeDefined();

      fireEvent.click(view.getByRole("button", { name: "Next image" }));
      const second = view.getByRole("dialog").querySelector('img[alt="Second"]');
      if (!second) throw new Error("Expected the pending second image.");
      fireEvent.error(second);
      act(() => jest.advanceTimersByTime(500));
      expect(view.getByRole("alert").textContent).toBe("Preview unavailable.");
    } finally {
      view.unmount();
    }
  });

  test("hides the portal, pauses a retained video, and restores its ready preview", async () => {
    const media = [
      { id: "video", kind: "video" as const, src: "blob:video", ariaLabel: "Preview video" },
    ];
    const dialog = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <MediaPreviewDialog {...baseProps} open media={media} />
      </Activity>
    );
    const view = render(dialog("visible"));
    const video = view.getByRole("dialog").querySelector("video");
    if (!video) throw new Error("Expected the video.");
    const pause = spyOn(video, "pause").mockImplementation(() => {});
    try {
      fireEvent.loadedData(video);
      await waitFor(() => expect(view.queryByRole("status") === null).toBe(true));
      view.rerender(dialog("hidden"));
      expect(view.queryByRole("dialog")).toBeNull();
      expect(pause).toHaveBeenCalledTimes(1);
      view.rerender(dialog("visible"));
      expect(view.getByRole("dialog").querySelector("video")).toBe(video);
      expect(view.queryByRole("status") === null).toBe(true);
      expect(view.getByRole("heading", { name: "Screenshots" })).toBeDefined();
    } finally {
      view.unmount();
      pause.mockRestore();
    }
  });

  test.each(["Activity", "close animation"])(
    "keeps a loaded image usable after %s",
    async (retention) => {
      const media = [
        { id: "image", kind: "image" as const, src: "blob:retained", alt: "Retained image" },
      ];
      const dialog = (open: boolean, mode: "visible" | "hidden" = "visible") => (
        <Activity mode={mode}>
          <MediaPreviewDialog
            {...baseProps}
            open={open}
            media={media}
            actions={<button type="button">Copy image</button>}
          />
        </Activity>
      );
      const view =
        retention === "close animation"
          ? renderDuringExitAnimation(dialog(true))
          : render(dialog(true));
      try {
        const image = view.getByRole("dialog").querySelector("img");
        if (!image) throw new Error("Expected a pending image.");
        fireEvent.load(image);
        await view.findByRole("button", { name: "Copy image" });
        view.rerender(retention === "Activity" ? dialog(true, "hidden") : dialog(false));
        view.rerender(dialog(true));
        expect(view.getByRole("dialog").querySelector("img") === image).toBe(true);
        expect(view.queryByRole("status") === null).toBe(true);
        expect(view.getByRole("img", { name: "Retained image" })).toBeDefined();
        expect(view.getByRole("button", { name: "Copy image" })).toBeDefined();
      } finally {
        view.unmount();
      }
    },
  );

  test.each(["new node", "new source"])("waits for media again after a %s", (change) => {
    jest.useFakeTimers();
    const dialog = (open: boolean, src = "https://example.invalid/first.png") => (
      <MediaPreviewDialog
        {...baseProps}
        open={open}
        media={[{ id: "image", kind: "image", src, alt: "Current image" }]}
      />
    );
    const view = render(dialog(true));
    try {
      const first = view.getByRole("dialog").querySelector("img");
      if (!first) throw new Error("Expected a pending image.");
      fireEvent.load(first);
      act(() => jest.advanceTimersByTime(500));
      expect(view.getByRole("img", { name: "Current image" })).toBeDefined();
      if (change === "new node") {
        view.rerender(dialog(false));
        view.rerender(dialog(true));
      } else {
        view.rerender(dialog(true, "https://example.invalid/second.png"));
      }
      const current = view.getByRole("dialog").querySelector("img");
      if (!current) throw new Error("Expected the current image.");
      expect(current === first).toBe(change === "new source");
      expect(view.getByRole("status")).toBeDefined();
      expect(view.queryByRole("img")).toBeNull();
      fireEvent.load(current);
      act(() => jest.advanceTimersByTime(500));
      expect(view.getByRole("img", { name: "Current image" })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("navigates images and videos in order with buttons, keyboard, and filmstrip", () => {
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          {
            id: "screenshot-1",
            kind: "image",
            src: "data:image/png;base64,AAAA",
            alt: "First screenshot",
            title: "hero.png",
            width: 1280,
            height: 720,
          },
          {
            id: "video-1",
            kind: "video",
            src: "blob:video",
            ariaLabel: "Preview video clip",
            title: "demo.mp4",
          },
          {
            id: "screenshot-2",
            kind: "image",
            src: "data:image/png;base64,BBBB",
            alt: "Second screenshot",
            title: "footer.png",
          },
        ]}
      />,
    );
    try {
      const dialog = view.getByRole("dialog");
      expect(view.getByText("1 / 3")).toBeDefined();
      expect(view.getByRole("heading", { name: "hero.png" })).toBeDefined();
      expect(dialog.textContent).toContain("1280 × 720");
      expect(view.getByRole("img", { name: "First screenshot" }).getAttribute("src")).toBe(
        "data:image/png;base64,AAAA",
      );

      fireEvent.keyDown(dialog, { key: "ArrowRight" });
      expect(view.getByText("2 / 3")).toBeDefined();
      const video = dialog.querySelector("video");
      if (!(video instanceof HTMLVideoElement)) {
        throw new Error("Expected the video element on slide 2.");
      }
      expect(video.getAttribute("aria-label")).toBe("Preview video clip");
      expect(video.muted).toBe(true);

      fireEvent.click(view.getByRole("button", { name: "View footer.png (3 of 3)" }));
      expect(view.getByText("3 / 3")).toBeDefined();
      expect(view.getByRole("img", { name: "Second screenshot" }).getAttribute("src")).toBe(
        "data:image/png;base64,BBBB",
      );

      fireEvent.keyDown(dialog, { key: "Home" });
      expect(view.getByText("1 / 3")).toBeDefined();
      fireEvent.keyDown(dialog, { key: "End" });
      expect(view.getByText("3 / 3")).toBeDefined();
      fireEvent.keyDown(dialog, { key: "ArrowLeft" });
      expect(view.getByText("2 / 3")).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("opens at initialIndex and supports zoom controls and reset on slide switch", () => {
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        initialIndex={1}
        media={[
          { id: "first", kind: "image", src: "data:image/png;base64,AAAA", alt: "First" },
          { id: "second", kind: "image", src: "data:image/png;base64,BBBB", alt: "Second" },
        ]}
      />,
    );
    try {
      const dialog = view.getByRole("dialog");
      expect(view.getByText("2 / 2")).toBeDefined();
      expect(view.getByRole("img", { name: "Second" })).toBeDefined();
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("100%");

      fireEvent.click(view.getByRole("button", { name: "Zoom in" }));
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");
      expect(view.getByRole("img", { name: "Second" }).style.transform).toContain("scale(1.25)");

      fireEvent.keyDown(dialog, { key: "0" });
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("100%");

      fireEvent.doubleClick(view.getByRole("img", { name: "Second" }));
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("200%");

      fireEvent.click(view.getByRole("button", { name: "Previous image" }));
      expect(view.getByText("1 / 2")).toBeDefined();
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("100%");
    } finally {
      view.unmount();
    }
  });

  test("exposes download filename and open file callback that closes the dialog", () => {
    const onOpenChange = mock((_open: boolean) => {});
    const onOpenFile = mock((_trigger: HTMLElement) => {});
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        onOpenChange={onOpenChange}
        media={[
          {
            id: "shot",
            kind: "image",
            src: "data:image/png;base64,AAAA",
            alt: "Dashboard",
            filePath: "/repo/screens/dashboard.png",
            onOpenFile,
          },
        ]}
      />,
    );
    try {
      const downloadLink = view.getByRole("link", { name: "Download media" });
      expect(downloadLink.getAttribute("download")).toBe("dashboard.png");
      expect(downloadLink.getAttribute("href")).toBe("data:image/png;base64,AAAA");

      const openFileButton = view.getByRole("button", { name: "Open file in workspace" });
      fireEvent.click(openFileButton);
      expect(onOpenFile).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    } finally {
      view.unmount();
    }
  });

  test("replaces a failed video with the unavailable label", () => {
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          { id: "video-1", kind: "video", src: "blob:video", ariaLabel: "Preview video clip" },
        ]}
      />,
    );
    try {
      const dialog = view.getByRole("dialog", { name: "Screenshots" });
      const video = dialog.querySelector("video");
      if (!video) throw new Error("Expected the video.");
      fireEvent.error(video);
      expect(view.getByText("Preview unavailable.")).toBeDefined();
      expect(dialog.querySelector("video")).toBeNull();
    } finally {
      view.unmount();
    }
  });

  test("replaces a failed image with the unavailable label and restores it on reopen", () => {
    const media = [
      {
        id: "screenshot-1",
        kind: "image" as const,
        src: "data:image/png;base64,AAAA",
        alt: "First screenshot",
        unavailableLabel: "Screenshot 1 is unavailable.",
      },
    ];
    const view = render(<MediaPreviewDialog {...baseProps} open media={media} />);
    try {
      fireEvent.error(view.getByRole("img", { hidden: true }));
      expect(view.getByText("Screenshot 1 is unavailable.")).toBeDefined();
      expect(view.queryByRole("img")).toBeNull();
      view.rerender(<MediaPreviewDialog {...baseProps} open={false} media={media} />);
      view.rerender(<MediaPreviewDialog {...baseProps} open media={media} />);
      expect(view.getByRole("img", { hidden: true })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("reports a media error to the caller without replacing the media", () => {
    const failures: string[] = [];
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          {
            id: "screenshot-1",
            kind: "image",
            src: "data:image/png;base64,AAAA",
            alt: "First screenshot",
          },
        ]}
        onMediaError={(media) => failures.push(media.src)}
      />,
    );
    try {
      fireEvent.error(view.getByRole("img", { hidden: true }));
      expect(failures).toEqual(["data:image/png;base64,AAAA"]);
      expect(view.getByRole("img", { hidden: true })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("renders repeated identical sources as separate filmstrip items", () => {
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          {
            id: "screenshot-1",
            kind: "image",
            src: "data:image/png;base64,AAAA",
            alt: "First screenshot",
          },
          {
            id: "screenshot-2",
            kind: "image",
            src: "data:image/png;base64,AAAA",
            alt: "Second screenshot",
          },
        ]}
      />,
    );
    try {
      const filmstrip = view.getByRole("group", { name: "Gallery filmstrip" });
      expect(filmstrip.querySelectorAll("button")).toHaveLength(2);
      expect(view.getByRole("img", { name: "First screenshot" })).toBeDefined();
      fireEvent.click(view.getByRole("button", { name: "Next image" }));
      expect(view.getByRole("img", { name: "Second screenshot" })).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  test("preserves the active slide and zoom when live updates append or prepend items", () => {
    const first = {
      id: "shot-1",
      kind: "image" as const,
      src: "data:image/png;base64,AAAA",
      alt: "First shot",
      title: "first.png",
    };
    const second = {
      id: "shot-2",
      kind: "image" as const,
      src: "data:image/png;base64,BBBB",
      alt: "Second shot",
      title: "second.png",
    };
    const third = {
      id: "shot-3",
      kind: "image" as const,
      src: "data:image/png;base64,CCCC",
      alt: "Third shot",
      title: "third.png",
    };
    const view = render(
      <MediaPreviewDialog {...baseProps} open initialIndex={0} media={[second]} />,
    );
    try {
      fireEvent.click(view.getByRole("button", { name: "Zoom in" }));
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");

      // Appending a new slide keeps the active slide and zoom intact.
      view.rerender(
        <MediaPreviewDialog {...baseProps} open initialIndex={0} media={[second, third]} />,
      );
      expect(view.getByText("1 / 2")).toBeDefined();
      expect(view.getByRole("heading", { name: "second.png" })).toBeDefined();
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");

      // Prepending an earlier slide that finished loading keeps `shot-2` active and zoomed.
      view.rerender(
        <MediaPreviewDialog {...baseProps} open initialIndex={0} media={[first, second, third]} />,
      );
      expect(view.getByText("2 / 3")).toBeDefined();
      expect(view.getByRole("heading", { name: "second.png" })).toBeDefined();
      expect(view.getByRole("button", { name: "Reset zoom" }).textContent).toBe("125%");
    } finally {
      view.unmount();
    }
  });

  test("resets copied confirmation when navigating to another slide", async () => {
    const originalClipboard = navigator.clipboard;
    const originalClipboardItem = globalThis.ClipboardItem;
    const write = mock(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write },
    });
    class FakeClipboardItem {
      readonly items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
      }
    }
    Object.defineProperty(globalThis, "ClipboardItem", {
      configurable: true,
      value: FakeClipboardItem,
    });

    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          { id: "first", kind: "image", src: "data:image/png;base64,AAAA", alt: "First" },
          { id: "second", kind: "image", src: "data:image/png;base64,BBBB", alt: "Second" },
        ]}
      />,
    );
    try {
      fireEvent.click(view.getByRole("button", { name: "Copy image" }));
      await view.findByRole("button", { name: "Image copied" });
      expect(write).toHaveBeenCalledTimes(1);

      fireEvent.click(view.getByRole("button", { name: "Next image" }));
      expect(view.getByRole("button", { name: "Copy image" })).toBeDefined();
      expect(view.queryByRole("button", { name: "Image copied" })).toBeNull();
    } finally {
      view.unmount();
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      });
      Object.defineProperty(globalThis, "ClipboardItem", {
        configurable: true,
        value: originalClipboardItem,
      });
    }
  });

  test("downloads cross-origin remote media via fetch blob button instead of a navigable anchor", async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(new Blob(["png"], { type: "image/png" })),
    );
    const createObjectUrl = spyOn(URL, "createObjectURL").mockReturnValue("blob:remote-copy");
    const revokeObjectUrl = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClick = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          {
            id: "remote",
            kind: "image",
            src: "https://cdn.example.invalid/chart.png",
            alt: "Chart",
            title: "Chart",
          },
        ]}
      />,
    );
    try {
      const image = view.getByRole("dialog").querySelector('img[alt="Chart"]');
      if (!image) throw new Error("Expected the remote image.");
      fireEvent.load(image);

      expect(view.queryByRole("link", { name: "Download media" })).toBeNull();
      const button = view.getByRole("button", { name: "Download media" });
      fireEvent.click(button);

      await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
      expect(fetchSpy).toHaveBeenCalledWith("https://cdn.example.invalid/chart.png");
      await waitFor(() => expect(anchorClick).toHaveBeenCalledTimes(1));
      expect(createObjectUrl).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      fetchSpy.mockRestore();
      createObjectUrl.mockRestore();
      revokeObjectUrl.mockRestore();
      anchorClick.mockRestore();
    }
  });

  test("opens as a tracked modal without locking body pointer events, hides #root, and wraps Tab focus", () => {
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);

    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[{ id: "img", kind: "image", src: "blob:fast", alt: "Fast image" }]}
      />,
    );
    try {
      const dialog = view.getByRole("dialog");
      expect(dialog.getAttribute("aria-modal")).toBe("true");
      expect(document.body.style.pointerEvents).toBe("");
      expect(root.getAttribute("aria-hidden")).toBe("true");
      expect(hasOpenModalDialog()).toBe(true);

      const zoomIn = view.getByRole("button", { name: "Zoom in" });
      const close = view.getByRole("button", { name: "Close" });
      close.focus();
      fireEvent.keyDown(dialog, { key: "Tab" });
      expect(document.activeElement).toBe(zoomIn);

      fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(close);
    } finally {
      view.unmount();
      expect(root.hasAttribute("aria-hidden")).toBe(false);
      expect(hasOpenModalDialog()).toBe(false);
      root.remove();
    }
  });

  test("renders downscaled thumbnailSrc in the filmstrip while keeping full-resolution src on the stage", () => {
    const view = render(
      <MediaPreviewDialog
        {...baseProps}
        open
        media={[
          {
            id: "a",
            kind: "image",
            src: "blob:full-a",
            thumbnailSrc: "blob:thumb-a",
            alt: "First capture",
          },
          {
            id: "b",
            kind: "image",
            src: "blob:full-b",
            thumbnailSrc: "blob:thumb-b",
            alt: "Second capture",
          },
        ]}
      />,
    );
    try {
      const dialog = view.getByRole("dialog");
      const stageImage = dialog.querySelector('img[alt="First capture"]');
      expect(stageImage?.getAttribute("src")).toBe("blob:full-a");

      const firstThumb = view.getByRole("button", { name: "View First capture (1 of 2)" });
      const secondThumb = view.getByRole("button", { name: "View Second capture (2 of 2)" });
      expect(firstThumb.querySelector("img")?.getAttribute("src")).toBe("blob:thumb-a");
      expect(secondThumb.querySelector("img")?.getAttribute("src")).toBe("blob:thumb-b");
      expect(view.getByRole("link", { name: "Download media" }).getAttribute("href")).toBe(
        "blob:full-a",
      );
    } finally {
      view.unmount();
    }
  });
});

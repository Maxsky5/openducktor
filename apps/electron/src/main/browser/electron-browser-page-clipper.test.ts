import { describe, expect, mock, test } from "bun:test";
import type { NativePageHitClip } from "@openducktor/process-native";
import { createMacPageClipper } from "./electron-browser-page-clipper";

type FakeView = { readonly name: string };

const handle = Buffer.from("window");
const createWindow = () => {
  let destroyed = false;
  return {
    isDestroyed: () => destroyed,
    getNativeWindowHandle: () => handle,
    destroy: () => {
      destroyed = true;
    },
  };
};

/** A right panel slot, and a 1280 px page panned by 750 px inside it. */
const SLOT = { x: 1047, y: 106, width: 393, height: 854 };
const PANNED_PAGE = { x: -750, y: 0, width: 1280, height: 854 };

describe("the macOS page clipper", () => {
  test("sends each window the hit clips of its pages, in window coordinates", () => {
    const sent = mock((_handle: Buffer, _clips: NativePageHitClip[]) => {});
    const clipper = createMacPageClipper<FakeView>(sent);
    const window = createWindow();
    const page: FakeView = { name: "page" };
    const otherPage: FakeView = { name: "other page" };

    clipper.place(window, page, SLOT, PANNED_PAGE);
    clipper.place(
      window,
      otherPage,
      { x: 0, y: 500, width: 400, height: 300 },
      { x: 0, y: 0, width: 400, height: 300 },
    );
    clipper.remove(window, page);

    expect(sent.mock.calls.map(([, clips]) => clips)).toEqual([
      [{ page: { x: 297, y: 106, width: 1280, height: 854 }, visible: SLOT }],
      [
        { page: { x: 297, y: 106, width: 1280, height: 854 }, visible: SLOT },
        {
          page: { x: 0, y: 500, width: 400, height: 300 },
          visible: { x: 0, y: 500, width: 400, height: 300 },
        },
      ],
      [
        {
          page: { x: 0, y: 500, width: 400, height: 300 },
          visible: { x: 0, y: 500, width: 400, height: 300 },
        },
      ],
    ]);
  });

  test("sends a clip only when it changed", () => {
    const sent = mock((_handle: Buffer, _clips: NativePageHitClip[]) => {});
    const clipper = createMacPageClipper<FakeView>(sent);
    const window = createWindow();
    const page: FakeView = { name: "page" };

    clipper.place(window, page, SLOT, PANNED_PAGE);
    clipper.place(window, page, SLOT, PANNED_PAGE);
    clipper.remove(window, { name: "page that never showed" });

    expect(sent).toHaveBeenCalledTimes(1);
  });

  test("sends a clip again after a failed send", () => {
    let fails = true;
    const sent = mock((_handle: Buffer, _clips: NativePageHitClip[]) => {
      if (fails) throw new Error("The native module did not load.");
    });
    const clipper = createMacPageClipper<FakeView>(sent);
    const window = createWindow();
    const page: FakeView = { name: "page" };

    expect(() => clipper.place(window, page, SLOT, PANNED_PAGE)).toThrow(
      "The native module did not load.",
    );
    fails = false;
    clipper.place(window, page, SLOT, PANNED_PAGE);

    expect(sent).toHaveBeenCalledTimes(2);
  });

  test("sends nothing to a closed window and forgets its pages", () => {
    const sent = mock((_handle: Buffer, _clips: NativePageHitClip[]) => {});
    const clipper = createMacPageClipper<FakeView>(sent);
    const window = createWindow();
    const page: FakeView = { name: "page" };
    clipper.place(window, page, SLOT, PANNED_PAGE);
    window.destroy();

    clipper.remove(window, page);
    clipper.remove(window, page);

    expect(sent).toHaveBeenCalledTimes(1);
  });

  test("gives each container a layer mask", () => {
    const container = { setBackgroundBlur: mock(() => {}), setBorderRadius: mock(() => {}) };
    createMacPageClipper(() => {}).prepareContainer(container);
    expect(container.setBackgroundBlur).toHaveBeenCalledWith(0);
    expect(container.setBorderRadius).toHaveBeenCalledWith(1);
  });
});

import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { fireEvent, render } from "@testing-library/react";
import { Activity, act, createElement, type ReactElement } from "react";
import { replaceNavigatorClipboard } from "@/test-utils/mock-clipboard";
import { withMockedToast } from "@/test-utils/mock-toast";
import { useCopyToClipboard } from "./use-copy-to-clipboard";

const writeClipboardMock = mock(async (_value: string) => {});
let restoreClipboard: (() => void) | null = null;

function ClipboardHookHarness(): ReactElement {
  const { copied, copyToClipboard } = useCopyToClipboard();

  return (
    <button
      type="button"
      data-testid="copy-harness"
      data-copied={copied ? "true" : "false"}
      onClick={() => {
        void copyToClipboard("# Spec");
      }}
    >
      Copy
    </button>
  );
}

describe("useCopyToClipboard", () => {
  beforeEach(() => {
    writeClipboardMock.mockClear();
    writeClipboardMock.mockImplementation(async () => {});
    restoreClipboard = replaceNavigatorClipboard(writeClipboardMock);
  });

  afterEach(() => {
    restoreClipboard?.();
    restoreClipboard = null;
  });

  test("resets copied state after two seconds", async () => {
    jest.useFakeTimers();
    try {
      await withMockedToast(async () => {
        const rendered = render(createElement(ClipboardHookHarness));

        try {
          const button = rendered.getByTestId("copy-harness");
          expect(button.getAttribute("data-copied")).toBe("false");

          await act(async () => {
            fireEvent.click(button);
            await Promise.resolve();
          });
          expect(button.getAttribute("data-copied")).toBe("true");

          act(() => {
            jest.advanceTimersByTime(2_000);
          });
          expect(button.getAttribute("data-copied")).toBe("false");
        } finally {
          rendered.unmount();
        }
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test("resets copied state after a hidden Activity shows again", async () => {
    jest.useFakeTimers();
    try {
      await withMockedToast(async () => {
        const harness = (mode: "visible" | "hidden") => (
          <Activity mode={mode}>
            <ClipboardHookHarness />
          </Activity>
        );
        const rendered = render(harness("visible"));

        try {
          const button = rendered.getByTestId("copy-harness");
          await act(async () => {
            fireEvent.click(button);
            await Promise.resolve();
          });
          expect(button.getAttribute("data-copied")).toBe("true");

          rendered.rerender(harness("hidden"));
          act(() => {
            jest.advanceTimersByTime(2_000);
          });
          rendered.rerender(harness("visible"));
          act(() => {
            jest.advanceTimersByTime(2_000);
          });
          expect(button.getAttribute("data-copied")).toBe("false");
        } finally {
          rendered.unmount();
        }
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

import { describe, expect, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { useStableCallback } from "./use-stable-callback";

describe("useStableCallback", () => {
  test("keeps one identity and calls the latest callback", () => {
    const hook = renderHook(({ suffix }) => useStableCallback((value: string) => value + suffix), {
      initialProps: { suffix: "-a" },
    });
    const first = hook.result.current;

    hook.rerender({ suffix: "-b" });

    expect(hook.result.current === first).toBe(true);
    expect(hook.result.current("value")).toBe("value-b");
    hook.unmount();
  });
});

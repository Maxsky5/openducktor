import "@openducktor/frontend-core/test-support/dom-environment";
import { describe, expect, test } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useCommentEdit } from "./use-comment-edit";

describe("useCommentEdit", () => {
  test("drops unsaved text when its owner closes the sheet, so the next comment opens read-only", () => {
    const { result, rerender } = renderHook(({ visible }) => useCommentEdit(visible), {
      initialProps: { visible: true },
    });
    act(() => result.current[1]("Unsaved text of the first comment"));
    expect(result.current[0]).toBe("Unsaved text of the first comment");

    rerender({ visible: false });
    rerender({ visible: true });

    expect(result.current[0]).toBeNull();
  });
});

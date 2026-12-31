import { expect, test } from "bun:test";
import type { BrowserViewInput } from "@openducktor/frontend-core/browser/browser-view";
import { bindPageInput } from "./live-page-input";

test("text inserted without a key reaches the page once and stays out of the local field", () => {
  const field = document.createElement("textarea");
  const input: BrowserViewInput[] = [];
  const unbind = bindPageInput(
    document.createElement("canvas"),
    field,
    (message) => input.push(message),
    false,
    () => {},
  );
  try {
    const insert = new InputEvent("beforeinput", {
      inputType: "insertText",
      data: "été 東京",
      cancelable: true,
    });
    field.dispatchEvent(insert);
    field.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertCompositionText",
        data: "字",
        isComposing: true,
      }),
    );
    expect(input).toEqual([{ type: "insert_text", text: "été 東京" }]);
    expect(insert.defaultPrevented).toBe(true);
  } finally {
    unbind();
  }
});

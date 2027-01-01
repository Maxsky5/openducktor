import { expect, test } from "bun:test";
import type { BrowserViewInput } from "@openducktor/frontend-core/browser/browser-view";
import { bindPageInput } from "./live-page-input";

function bindKeyboard() {
  const field = document.createElement("textarea");
  const input: BrowserViewInput[] = [];
  const unbind = bindPageInput(
    document.createElement("canvas"),
    field,
    (message) => input.push(message),
    false,
    () => {},
  );
  return { field, input, unbind };
}

test("text inserted without a key reaches the page once and stays out of the local field", () => {
  const { field, input, unbind } = bindKeyboard();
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

test("AltGr commits text once, even on a clipboard shortcut key", () => {
  const { field, input, unbind } = bindKeyboard();
  try {
    const key = new KeyboardEvent("keydown", {
      key: "@",
      code: "KeyQ",
      ctrlKey: true,
      altKey: true,
      cancelable: true,
    });
    field.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(false);
    field.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertText", data: "@", cancelable: true }),
    );
    field.dispatchEvent(
      Object.assign(new KeyboardEvent("keydown", { key: "©", code: "KeyC" }), {
        getModifierState: (name: string) => name === "AltGraph",
      }),
    );
    field.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "insertText", data: "©", cancelable: true }),
    );
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "c", code: "KeyC", ctrlKey: true }));
    expect(input).toEqual([
      { type: "insert_text", text: "@" },
      { type: "insert_text", text: "©" },
      { type: "copy", cut: false },
    ]);
  } finally {
    unbind();
  }
});

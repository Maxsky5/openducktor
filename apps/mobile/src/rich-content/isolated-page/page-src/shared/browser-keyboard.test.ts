import { expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (globalThis.document === undefined) GlobalRegistrator.register();
const { createBrowserKeyboard } = await import("./browser-keyboard");

test("mobile input sends the committed character once and drops cancelled edits", () => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  try {
    const sent: unknown[] = [];
    createBrowserKeyboard((message) => sent.push(message));
    const field = root.querySelector("textarea")!;
    const input = (value: string, inputType: string) => {
      field.value = value;
      field.dispatchEvent(new InputEvent("input", { inputType }));
    };
    const compose = (text: string) => {
      field.dispatchEvent(new Event("compositionstart"));
      for (const value of ["n", "ni", text]) input(value, "insertCompositionText");
      field.dispatchEvent(Object.assign(new Event("compositionend"), { data: text }));
    };
    compose("你");
    input("你", "insertFromComposition");
    compose("");
    input("!", "insertText");
    field.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward" }));
    expect(sent).toEqual([
      { type: "insert_text", text: "你" },
      { type: "insert_text", text: "!" },
      { type: "key", key: "Backspace" },
    ]);
  } finally {
    root.remove();
  }
});

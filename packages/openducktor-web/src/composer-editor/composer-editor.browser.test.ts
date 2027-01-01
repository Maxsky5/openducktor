import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestWebView, serveFixturePage } from "../browser-fixture-page.test-support";

let view: Bun.WebView;
let app: Bun.Server<unknown>;

// The page has no Tailwind build. These rules give the editor the lines and the chips of the app.
const PAGE_STYLES = `
  body { margin: 0; width: 240px; font: 15px/24px monospace; }
  p { margin: 0; }
  [role=combobox] { outline: none; line-height: 24px; }
  .inline-flex { display: inline-flex; }
  .h-6 { height: 24px; box-sizing: border-box; }
  .align-top { vertical-align: top; }
  .align-middle { vertical-align: middle; }
  .absolute { position: absolute; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; }
`;

// The page acts as on a Mac on each system, so Command+Backspace also runs in Chromium. A test can
// move the clock, because the undo history starts a new step after a pause.
const PAGE_SETUP = `
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  window.clockShift = 0;
  const readClock = Date.now.bind(Date);
  Date.now = () => readClock() + window.clockShift;
`;

beforeAll(async () => {
  app = await serveFixturePage(
    new URL(
      "../../../frontend/src/components/features/agents/agent-chat/composer-editor/composer-editor.fixture.tsx",
      import.meta.url,
    ),
    `<style>${PAGE_STYLES}</style><script>${PAGE_SETUP}</script>`,
  );
  view = createTestWebView();
  await view.navigate(app.url.href);
  await view.scrollTo("[role=combobox]", { timeout: 3_000 });
}, 30_000);

afterAll(() => {
  view.close();
  void app.stop();
});

let draftNumber = 0;
/** Opens a draft with its caret at the end. A `[name]` in `text` is a file chip. */
const open = async (text: string, key = `draft-${++draftNumber}`): Promise<void> => {
  await view.evaluate(`composer.open(${JSON.stringify(key)}, ${JSON.stringify(text)})`);
};
const readText = (): Promise<string> => view.evaluate("composer.text()");
/** The browser can handle a key a moment after `press` returns. */
const expectText = async (expected: string): Promise<void> => {
  const deadline = performance.now() + 1_500;
  while ((await readText()) !== expected && performance.now() < deadline) await Bun.sleep(10);
  expect(await readText()).toBe(expected);
};
const isWebKit = process.platform === "darwin";
/**
 * Presses a key as the user does. WebKit runs the editing command of a key without a modifier and
 * sends no key event, so the page gets that event first and can take the key.
 */
const press = async (key: string, ...modifiers: ("Meta" | "Shift" | "Alt")[]): Promise<void> => {
  if (isWebKit && modifiers.length === 0) {
    const isTaken = await view.evaluate(`!document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);
    if (isTaken) return;
  }
  await view.press(key, { modifiers });
};
const undo = () => press("z", "Meta");
const redo = () => press("z", "Meta", "Shift");
/** The Edit menu reaches the page as an input event, not as a key. */
const chooseUndoInMenu = () =>
  view.evaluate(`document.querySelector('[role=combobox]').dispatchEvent(
    new InputEvent('beforeinput', { inputType: 'historyUndo', bubbles: true, cancelable: true }))`);
const chipBox = (): Promise<{ left: number; right: number; top: number }> =>
  view.evaluate("document.querySelector('[data-composer-chip]').getBoundingClientRect().toJSON()");
/** Composes `draft` with an input method editor, and ends with Enter, which picks `result`. */
const compose = async (draft: string, result: string): Promise<void> => {
  if (!isWebKit) {
    const caret = { selectionStart: draft.length, selectionEnd: draft.length };
    await view.cdp("Input.imeSetComposition", { text: draft, ...caret });
    await view.cdp("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      windowsVirtualKeyCode: 229,
    });
    await view.cdp("Input.insertText", { text: result });
    return;
  }
  // WebKit has no command for a composition, so the page gets its events and its text changes.
  await view.evaluate(`(async () => {
    const editor = document.querySelector('[role=combobox]');
    const send = (event) => editor.dispatchEvent(event);
    const options = { bubbles: true, cancelable: true };
    const { anchorNode, anchorOffset } = getSelection();
    const text = document.createTextNode('');
    send(new CompositionEvent('compositionstart', { ...options, data: '' }));
    anchorNode.insertBefore(text, anchorNode.childNodes[anchorOffset] ?? null);
    for (const data of [${JSON.stringify(draft)}, ${JSON.stringify(result)}]) {
      send(new CompositionEvent('compositionupdate', { ...options, data }));
      text.data = data;
      getSelection().collapse(text, data.length);
      send(new InputEvent('input', { ...options, data, inputType: 'insertCompositionText', isComposing: true }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    send(new KeyboardEvent('keydown', { ...options, key: 'Enter', keyCode: 229, isComposing: true }));
    send(new CompositionEvent('compositionend', { ...options, data: ${JSON.stringify(result)} }));
    await new Promise((resolve) => setTimeout(resolve, 60));
  })()`);
};
/** Text that comes more than half a second later starts a new undo step. */
const pauseTyping = () => view.evaluate("(clockShift += 1_000)");

describe("Command+Backspace", () => {
  test.each([
    ["the text of the line", "one two", ""],
    ["only the last line", "first\nsecond", "first\n"],
    ["the text and the chip before the caret", "see [a.ts] now", ""],
    ["a chip right before the caret", "see [a.ts]", ""],
    ["a chip that starts the line", "first\n[a.ts] now", "first\n"],
  ])("deletes %s, and one undo brings it back", async (_what, before, after) => {
    await open(before);
    await press("Backspace", "Meta");
    await expectText(after);
    await undo();
    await expectText(before);
    await redo();
    await expectText(after);
  });

  test("deletes only the part of a wrapped line that shows on the line of the caret", async () => {
    const words = "alpha bravo charlie delta echo foxtrot golf hotel";
    await open(words);
    await press("Backspace", "Meta");
    await Bun.sleep(100);
    const left = await readText();
    expect(words.startsWith(left)).toBe(true);
    expect(left.length).toBeGreaterThan(0);
    expect(left.length).toBeLessThan(words.length);
    await undo();
    await expectText(words);
  });

  test("keeps the text that the user typed just before as its own undo step", async () => {
    await open("");
    await view.type("typed");
    await press("Backspace", "Meta");
    await expectText("");
    await undo();
    await expectText("typed");
  });

  test("joins the line to the one before at the start of a line", async () => {
    await open("first\n");
    await press("Backspace", "Meta");
    await expectText("first");
  });
});

describe("undo", () => {
  test("takes back a line break, and a picked chip with its typed text", async () => {
    await open("");
    await view.type("one");
    await pauseTyping();
    await press("Enter", "Shift");
    await expectText("one\n");
    await pauseTyping();
    await view.type("@app");
    await view.scrollTo("[role=option]", { timeout: 3_000 });
    await press("Enter");
    await expectText("one\n[app.ts]");
    await undo();
    await expectText("one\n@app");
    await undo();
    await expectText("one\n");
    await undo();
    await expectText("one");
  });

  test("takes back a paste of several lines from the Edit menu", async () => {
    await open("before ");
    await view.evaluate(`(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'one\\r\\n\\r\\ntwo');
      document.querySelector('[role=combobox]').dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    })()`);
    await expectText("before one\n\ntwo");
    await chooseUndoInMenu();
    await expectText("before ");
  });

  test("takes back a recalled prompt and the delete of a selection with a chip", async () => {
    await open("");
    await view.evaluate("composer.setRecalledPrompt('fix [a.ts] now')");
    await press("ArrowUp");
    await expectText("fix [a.ts] now");
    await press("a", "Meta");
    await press("Backspace");
    await expectText("");
    await undo();
    await expectText("fix [a.ts] now");
    await undo();
    await expectText("");
  });

  test("takes back the delete of a selection without the text typed just before", async () => {
    await open("");
    await view.type("typed");
    await press("a", "Meta");
    await press("Backspace");
    await expectText("");
    await undo();
    await expectText("typed");
  });

  test("takes back a line break over the whole text, and text goes in after the break", async () => {
    await open("see [a.ts] now");
    await press("a", "Meta");
    await press("Enter", "Shift");
    await expectText("\n");
    await undo();
    await expectText("see [a.ts] now");
    await redo();
    await expectText("\n");
    await view.type("next");
    await expectText("\nnext");
  });

  test("never brings a draft back in another chat", async () => {
    await open("", "chat-a");
    await view.type("secret of a");
    await open("draft of b", "chat-b");
    await undo();
    await chooseUndoInMenu();
    await expectText("draft of b");
    await view.type("!");
    await expectText("draft of b!");
    await open("secret of a", "chat-a");
    await undo();
    await expectText("secret of a");
  });

  test("never brings a sent message back", async () => {
    await open("");
    await view.type("message");
    await press("Enter");
    await view.evaluate("composer.change('')");
    await undo();
    await expectText("");
  });
});

describe("typing", () => {
  test("a message that returns before the text of the user keeps the caret in that text", async () => {
    await open("new text");
    for (const _letter of "text") await press("ArrowLeft");
    // The browser reports the new place of its caret in a later task.
    await Bun.sleep(50);
    await view.evaluate("composer.change('failed\\n\\nnew text')");
    await view.type("my ");
    await expectText("failed\n\nnew my text");
  });

  test("the caret passes a chip in one step, and Backspace removes the chip", async () => {
    await open("a[a.ts]b");
    await press("ArrowLeft");
    await press("ArrowLeft");
    await view.type("x");
    await expectText("ax[a.ts]b");
    await press("ArrowRight");
    await press("Backspace");
    await expectText("axb");
  });

  test("an arrow key recalls a prompt only from the first line on screen", async () => {
    await open("alpha bravo charlie delta echo foxtrot golf hotel");
    await view.evaluate("composer.setRecalledPrompt('older')");
    await press("ArrowUp");
    await Bun.sleep(100);
    expect(await readText()).toStartWith("alpha");
    await press("ArrowUp");
    await press("ArrowUp");
    await press("ArrowUp");
    await expectText("older");
  });

  test.each(["", "[a.ts]"])(
    "an input method editor composes after %j, and its Enter does not send",
    async (before) => {
      await open(before);
      await compose("にほん", "日本");
      await expectText(`${before}日本`);
      expect(await view.evaluate("composer.sent")).toEqual([]);
      // In Safari, ProseMirror ignores keys for half a second after a composition.
      await chooseUndoInMenu();
      await expectText(before);
    },
  );

  test("a press on a chip puts the caret on the near side of it", async () => {
    await open("a[a.ts]b");
    const box = await chipBox();
    await view.click(box.left + 2, box.top + 10);
    await view.type("<");
    await expectText("a<[a.ts]b");
    const moved = await chipBox();
    await view.click(moved.right - 2, moved.top + 10);
    await view.type(">");
    await expectText("a<[a.ts]>b");
  });
});

describe("layout", () => {
  test("a draft shows its chips in the first frame, and a chip does not make its line higher", async () => {
    const shown = await view.evaluate(`(async () => {
      composer.open('layout', 'text\\n[a.ts] text');
      await Promise.resolve();
      const editor = document.querySelector('[role=combobox]');
      const [text, chip] = [...editor.children].map((line) => line.getBoundingClientRect().height);
      return {
        chip: editor.querySelector('[data-composer-chip]').textContent,
        extraHeight: chip - text,
      };
    })()`);
    expect(shown).toEqual({ chip: "a.ts", extraHeight: 0 });
  });

  test("typed text takes the place of the placeholder", async () => {
    const textTop = (text: string): Promise<number> =>
      view.evaluate(`(() => {
        const root = document.querySelector('[role=combobox]').parentElement.parentElement;
        const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          if (texts.currentNode.data !== ${JSON.stringify(text)}) continue;
          const range = document.createRange();
          range.selectNodeContents(texts.currentNode);
          const { top } = range.getBoundingClientRect();
          return top - texts.currentNode.parentElement.parentElement.getBoundingClientRect().top;
        }
        throw new Error('The page does not show the text.');
      })()`);
    await open("");
    const placeholder = await textTop("Type a message");
    await view.type("Typed");
    await expectText("Typed");
    expect(await textTop("Typed")).toBe(placeholder);
  });
});

import { waitForExpectation } from "@openducktor/frontend-core/test-support/wait-for-expectation";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  buildAppStyles,
  createTestWebView,
  serveFixturePage,
} from "../browser-fixture-page.test-support";

let view: Bun.WebView;
let app: Bun.Server<unknown>;

const PAGE_STYLES = "body { margin: 0; width: 240px; }";

// The page acts as on a Mac on each system, so Command+Backspace also runs in Chromium. A test can
// move the clock, because the undo history starts a new step after a pause.
const PAGE_SETUP = `
  Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
  window.clockShift = 0;
  const readClock = Date.now.bind(Date);
  Date.now = () => readClock() + window.clockShift;
`;

let draftNumber = 0;

beforeAll(async () => {
  app = await serveFixturePage(
    new URL(
      "../../../frontend/src/components/features/agents/agent-chat/composer-editor/composer-editor.fixture.tsx",
      import.meta.url,
    ),
    `<style>${await buildAppStyles()}${PAGE_STYLES}</style><script>${PAGE_SETUP}</script>`,
  );
  view = createTestWebView();
  await view.navigate(app.url.href);
  await view.scrollTo("[role=combobox]", { timeout: 3_000 });
  expect(
    await view.evaluate("document.fonts.load('15px \"Space Grotesk\"').then((f) => f.length)"),
  ).toBe(1);
  // Windows reads its emoji font from the disk at the first emoji. On a cold machine, that can take
  // longer than the time limit of one test.
  await open("😀");
  await view.evaluate("document.querySelector('[role=combobox]').offsetWidth");
}, 30_000);

afterAll(() => {
  view.close();
  void app.stop();
});

/** Opens a draft with its caret at the end. `[a.ts]` is a file chip, and `[@opus]` a model mention. */
const open = async (
  text: string,
  key = `draft-${++draftNumber}`,
  fieldClassName = "",
): Promise<void> => {
  await view.evaluate(`composer.open(...${JSON.stringify([key, text, fieldClassName])})`);
};
const readText = (): Promise<string> => view.evaluate("composer.text()");
/** The browser can handle a key a moment after `press` returns. */
const expectText = (expected: string): Promise<void> =>
  waitForExpectation(async () => expect(await readText()).toBe(expected));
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
/** Chrome types a `z` with Meta on Linux and Windows when nothing takes the key, so it gets no text. */
const pressHistoryKey = (...modifiers: ("Meta" | "Shift")[]) =>
  isWebKit
    ? press("z", ...modifiers)
    : view.cdp("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: "z",
        code: "KeyZ",
        windowsVirtualKeyCode: 90,
        modifiers: modifiers.includes("Shift") ? 12 : 4,
      });
const undo = () => pressHistoryKey("Meta");
const redo = () => pressHistoryKey("Meta", "Shift");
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
    await view.cdp("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Process",
      windowsVirtualKeyCode: 229,
    });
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
    send(new KeyboardEvent('keydown', { ...options, key: 'Process', keyCode: 229 }));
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
/** Selects the whole draft. The browser reports its new selection in a later task. */
const selectAll = async (): Promise<void> => {
  await press("a", "Meta");
  await waitForExpectation(async () =>
    expect(await view.evaluate("getSelection().isCollapsed")).toBe(false),
  );
};
/** Inserts text without a key press, as the emoji panel, dictation, and text expanders do. */
const insertText = (text: string) =>
  isWebKit
    ? view.evaluate(`document.execCommand('insertText', false, ${JSON.stringify(text)})`)
    : view.cdp("Input.insertText", { text });
const pasteText = (text: string) =>
  view.evaluate(`(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', ${JSON.stringify(text)});
    document.querySelector('[role=combobox]').dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  })()`);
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
    await pasteText("one\r\n\r\ntwo");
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

describe("drag and drop", () => {
  /** Drops `setUp` of a drag on the left edge of the first line, as the browser reports it. */
  const dropAtStart = (setUp: string, modifiers = ""): Promise<void> =>
    view.evaluate(`(() => {
      const editor = document.querySelector('[role=combobox]');
      const { left, top } = editor.firstElementChild.getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      const send = (type, target, place) => target.dispatchEvent(
        new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true, ...place }));
      ${setUp}
      send('drop', editor, { clientX: left + 1, clientY: top + 12, ${modifiers} });
    })()`);

  test("moves the selected text with its chip, and one undo moves it back", async () => {
    await open("one [a.ts]");
    await press("ArrowLeft", "Shift");
    await dropAtStart(`
      const chip = editor.querySelector('[data-composer-chip]');
      const box = chip.getBoundingClientRect();
      send('dragstart', chip, { clientX: box.left + 5, clientY: box.top + 5 });`);
    await expectText("[a.ts]one ");
    await undo();
    await expectText("one [a.ts]");
  });

  test("keeps the menu closed when the dropped text makes a trigger part of a longer word", async () => {
    await open("@app end");
    await view.evaluate(`(() => {
      const editor = document.querySelector('[role=combobox]');
      const text = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 4);
      const { right, top } = range.getBoundingClientRect();
      const dataTransfer = new DataTransfer();
      dataTransfer.setData('text/plain', ' and more');
      editor.dispatchEvent(new DragEvent('drop', {
        dataTransfer, clientX: right, clientY: top + 8, bubbles: true, cancelable: true }));
    })()`);
    await expectText("@app and more end");
    await press("Enter");
    expect(await view.evaluate("composer.sent")).toEqual(["@app and more end"]);
  });

  test("a copy of a chip is a chip of its own, so a pick goes in next to it", async () => {
    await open("[a.ts]");
    await press("ArrowLeft", "Shift");
    await dropAtStart(
      `
      const chip = editor.querySelector('[data-composer-chip]');
      const box = chip.getBoundingClientRect();
      send('dragstart', chip, { clientX: box.left + 5, clientY: box.top + 5, altKey: true });`,
      "altKey: true",
    );
    await expectText("[a.ts][a.ts]");
    await press("ArrowRight");
    await press("ArrowRight");
    await view.type(" @app");
    await view.scrollTo("[role=option]", { timeout: 3_000 });
    await press("Enter");
    await expectText("[a.ts][a.ts] [app.ts]");
  });

  test("puts text from another page in as plain text", async () => {
    await open("end");
    await dropAtStart(`
      dataTransfer.setData('text/plain', 'a\\r\\nb ');
      dataTransfer.setData('text/html', '<b>a</b>');`);
    await expectText("a\nb end");
    await undo();
    await expectText("end");
  });
});

describe("typing", () => {
  test("the arrow keys pass chips that have no text before them", async () => {
    await open("[a.ts][b.ts]");
    for (const _chip of "ab") await press("ArrowLeft");
    await press("ArrowRight");
    await view.type("between");
    await expectText("[a.ts]between[b.ts]");

    await open("[a.ts][b.ts]");
    for (const _chip of "ab") await press("ArrowLeft");
    for (const _chip of "ab") await press("ArrowRight", "Shift");
    // The browser handles a key with a modifier a moment after `press` returns.
    await Bun.sleep(50);
    await press("Backspace");
    await expectText("");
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

  // ProseMirror ignores keys for half a second after a composition in Safari, so the tests that
  // select with a key run before the other compositions.
  test.each(["one two\nthree", "see [a.ts]\nnow"])(
    "an emoji from the system panel replaces all of %j, and one undo brings it back",
    async (before) => {
      await open(before);
      await selectAll();
      await insertText("😀");
      await expectText("😀");
      await chooseUndoInMenu();
      await expectText(before);
    },
  );

  test("a composition replaces several lines, and paste and undo work after it", async () => {
    await open("one two\nthree");
    await selectAll();
    await compose("^", "ê");
    await expectText("ê");
    await pasteText(" pasted");
    await expectText("ê pasted");
    await chooseUndoInMenu();
    await expectText("ê");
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
  /** Runs `body` in the page with the parts of the editor that a layout test measures. */
  const measure = <Result>(body: string): Promise<Result> =>
    view.evaluate(`(async () => {
      const editor = document.querySelector('[role=combobox]');
      const lines = [...editor.children];
      const textRects = (root) => {
        const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const rects = [];
        while (texts.nextNode()) {
          range.selectNodeContents(texts.currentNode);
          rects.push(...range.getClientRects());
        }
        return rects.filter(({ width }) => width > 0);
      };
      ${body}
    })()`);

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

  test("the first letter takes the place of the placeholder and keeps the height of the field", async () => {
    await open("");
    const empty = await measure(`return {
      top: textRects(document.querySelector('.truncate.text-muted-foreground'))[0].top,
      height: editor.parentElement.parentElement.getBoundingClientRect().height,
    }`);
    await view.type("T");
    await expectText("T");
    const typed = await measure(`return {
      top: textRects(editor)[0].top,
      height: editor.parentElement.parentElement.getBoundingClientRect().height,
    }`);
    expect(typed).toEqual(empty);
  });

  test("text has the letters and the line wraps of the same text on the page", async () => {
    await open("office waffle -> first  fluff, and a word-that-is-too-long-for-one-line of it");
    const { shown, expected } = await measure<{ shown: number[]; expected: number[] }>(`
      const copy = document.createElement('div');
      copy.className = 'whitespace-pre-wrap break-words px-3 text-[15px] leading-6';
      copy.textContent = composer.text();
      document.body.append(copy);
      const widths = (root) => textRects(root).map(({ width }) => Math.round(width * 10) / 10);
      const result = { shown: widths(lines[0]), expected: widths(copy) };
      copy.remove();
      return result;
    `);
    expect(expected.length).toBeGreaterThan(2);
    expect(shown).toEqual(expected);
  });

  test("a chip sits level with the text next to it", async () => {
    await open("see [a.ts] now");
    const offset = await measure<number>(`
      const middle = ({ top, bottom }) => (top + bottom) / 2;
      const chip = editor.querySelector('[data-composer-chip] .inline-flex');
      return middle(chip.getBoundingClientRect()) - middle(textRects(lines[0])[0])`);
    expect(Math.abs(offset)).toBeLessThan(1);
  });

  test("a chip without text before it leaves room for the caret", async () => {
    await open("[a.ts][b.ts]\ntext [c.ts]");
    const rooms = await measure(`
      const [first, second, third] = [...editor.querySelectorAll('[data-composer-chip] > span > .inline-flex')]
        .map((chip) => chip.getBoundingClientRect());
      const margin = parseFloat(getComputedStyle(editor.querySelector('.inline-flex')).marginRight);
      const rooms = [
        first.left - lines[0].getBoundingClientRect().left,
        second.left - first.right - margin,
        third.left - textRects(lines[1])[0].right,
      ];
      return rooms.map(Math.round)`);
    expect(rooms).toEqual([1, 1, 0]);
  });

  test("a model mention shows the space that the sent message gets next to a word", async () => {
    await open("ask[@opus], then");
    const { before, after } = await measure<{ before: number; after: number }>(`
      const mention = editor.querySelector('[data-composer-chip] [tabindex]').getBoundingClientRect();
      const texts = textRects(lines[0]);
      return { before: mention.left - texts[0].right, after: texts.at(-1).left - mention.right }`);
    expect(before).toBeGreaterThan(2);
    expect(after).toBeLessThan(1);
  });

  test("a field with a smaller font keeps the height of its lines", async () => {
    await open("small text", "small", "text-sm");
    const height = await measure<number>("return lines[0].getBoundingClientRect().height");
    expect(height).toBeGreaterThanOrEqual(24);
  });

  test("a long draft scrolls only as far as the line of the caret", async () => {
    await open(Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n"));
    await press("Enter", "Shift");
    await view.type("end");
    const below = await measure<number>(
      "return editor.getBoundingClientRect().bottom - textRects(lines.at(-1))[0].bottom",
    );
    // The browser scrolls by parts of a pixel.
    expect(below).toBeGreaterThan(-1);
    expect(below).toBeLessThan(4);
  });
});

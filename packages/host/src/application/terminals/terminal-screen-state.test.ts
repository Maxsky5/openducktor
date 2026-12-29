import { afterEach, describe, expect, test } from "bun:test";
import { TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES } from "@openducktor/contracts";
import { Terminal } from "@xterm/headless";
import type { IBufferCell } from "@xterm/headless";
import { TerminalScreenState } from "./terminal-screen-state";

const encoder = new TextEncoder();
const write = (terminal: Terminal, data: Uint8Array): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve));
const writeScreen = (screen: TerminalScreenState, data: Uint8Array): Promise<void> =>
  new Promise((resolve) => screen.write(data, resolve));
const disposables: Array<{ dispose(): void }> = [];
afterEach(() => {
  for (const disposable of disposables.splice(0)) disposable.dispose();
});
/** A screen, a terminal that shows the same output, and a terminal that reconnects. */
const openScreens = (columns: number, rows: number, restoredRows = rows) => {
  const screen = new TerminalScreenState({ columns, rows });
  const original = new Terminal({ cols: columns, rows, allowProposedApi: true });
  const restored = new Terminal({ cols: columns, rows: restoredRows, allowProposedApi: true });
  disposables.push(screen, original, restored);
  const writeOutput = async (output: string | Uint8Array, terminals: Terminal[]) => {
    const bytes = output instanceof Uint8Array ? output : encoder.encode(output);
    await Promise.all([
      writeScreen(screen, bytes),
      ...terminals.map((terminal) => write(terminal, bytes)),
    ]);
  };
  return {
    screen,
    original,
    restored,
    /** Writes the output, then restores the reconnecting terminal from a snapshot. */
    restoreAfter: async (output: string | Uint8Array) => {
      await writeOutput(output, [original]);
      await write(restored, screen.snapshot().payload);
    },
    writeAll: (output: string | Uint8Array) => writeOutput(output, [original, restored]),
  };
};
const visibleLines = (terminal: Terminal): string[] =>
  Array.from(
    { length: terminal.rows },
    (_, row) =>
      terminal.buffer.active.getLine(terminal.buffer.active.viewportY + row)?.translateToString() ??
      "",
  );
const linkAt = (terminal: Terminal, column: number) => {
  // SAFETY: xterm 6.0.0 stores OSC 8 IDs on cells and resolves them through this core service.
  const core = (
    terminal as Terminal & {
      _core: {
        _oscLinkService: { getLinkData(id: number): { id?: string; uri: string } | undefined };
      };
    }
  )._core;
  // SAFETY: xterm 6.0.0 buffer cells expose the OSC 8 ID in extended attributes.
  const cell = terminal.buffer.active.getLine(0)?.getCell(column) as
    | (IBufferCell & { extended: { urlId: number } })
    | undefined;
  return cell ? core._oscLinkService.getLinkData(cell.extended.urlId) : undefined;
};
const underlineAttributes = (cell: IBufferCell | undefined) => {
  if (!cell) throw new Error("Expected a terminal cell");
  // SAFETY: xterm 6.0.0 buffer cells inherit these attribute methods.
  const attributes = cell as IBufferCell & {
    getUnderlineStyle(): number;
    getUnderlineColor(): number;
  };
  return { style: attributes.getUnderlineStyle(), color: attributes.getUnderlineColor() };
};
const cursorAppearance = (terminal: Terminal) => {
  // SAFETY: xterm 6.0.0 stores DECSCUSR state in these core modes.
  const xterm = terminal as Terminal & {
    _core: { coreService: { decPrivateModes: { cursorStyle?: string; cursorBlink?: boolean } } };
  };
  const { cursorStyle, cursorBlink } = xterm._core.coreService.decPrivateModes;
  return { cursorStyle, cursorBlink };
};
const colorEvents = (terminal: Terminal) => {
  const events: Array<{ type: number; index?: number; color?: number[] }> = [];
  // SAFETY: xterm 6.0.0 emits parsed OSC color changes from this internal handler.
  const core = terminal as Terminal & {
    _core: {
      _inputHandler: {
        onColor(listener: (requests: typeof events) => void): void;
      };
    };
  };
  core._core._inputHandler.onColor((requests) => events.push(...requests));
  return events;
};

describe("TerminalScreenState", () => {
  test("joins wrapped rows into one output line", async () => {
    const screen = new TerminalScreenState({ columns: 80, rows: 24 });
    disposables.push(screen);
    const line = "x".repeat(70_000);
    await writeScreen(screen, encoder.encode(line));
    expect(screen.outputTail(20)).toEqual([line]);
  });
  test("restores indexed and default colors after old output is gone", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const events = colorEvents(restored);
    await writeScreen(
      screen,
      encoder.encode(
        "\u001b]4;1;#112233;2;rgb:4444/5555/6666\u0007" +
          "\u001b]10;#010203;#040506;#070809\u0007A",
      ),
    );

    await write(restored, screen.snapshot().payload);
    expect(events).toEqual([
      { type: 2 },
      { type: 2, index: 256 },
      { type: 2, index: 257 },
      { type: 2, index: 258 },
      { type: 1, index: 1, color: [17, 34, 51] },
      { type: 1, index: 2, color: [68, 85, 102] },
      { type: 1, index: 256, color: [1, 2, 3] },
      { type: 1, index: 257, color: [4, 5, 6] },
      { type: 1, index: 258, color: [7, 8, 9] },
    ]);
    expect(visibleLines(restored)[0]).toStartWith("A");
    screen.dispose();
    restored.dispose();
  });

  test("restores color resets without old overrides", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const events = colorEvents(restored);
    await writeScreen(
      screen,
      encoder.encode("\u001b]4;1;#112233;2;#445566\u0007\u001b]10;#010203;#040506;#070809\u0007"),
    );
    await write(restored, screen.snapshot().payload);

    await writeScreen(screen, encoder.encode("\u001b]104;1\u001b\\\u001b]111\u001b\\"));
    events.length = 0;
    restored.reset();
    await write(restored, screen.snapshot().payload);
    expect(events).toEqual([
      { type: 2 },
      { type: 2, index: 256 },
      { type: 2, index: 257 },
      { type: 2, index: 258 },
      { type: 1, index: 2, color: [68, 85, 102] },
      { type: 1, index: 256, color: [1, 2, 3] },
      { type: 1, index: 258, color: [7, 8, 9] },
    ]);

    await writeScreen(
      screen,
      encoder.encode("\u001b]104\u001b\\\u001b]110\u001b\\\u001b]112\u001b\\"),
    );
    events.length = 0;
    restored.reset();
    await write(restored, screen.snapshot().payload);
    expect(events).toEqual([
      { type: 2 },
      { type: 2, index: 256 },
      { type: 2, index: 257 },
      { type: 2, index: 258 },
    ]);
    screen.dispose();
    restored.dispose();
  });

  test.each(["normal", "alternate"])(
    "restores active OSC 8 links in the %s buffer",
    async (buffer) => {
      const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
      await restoreAfter(
        `${buffer === "alternate" ? "\u001b[?1049h" : ""}\u001b]8;id=active;https://example.com/active\u001b\\A`,
      );
      expect(linkAt(restored, 0)).toEqual(linkAt(original, 0));
      await writeAll("B\u001b]8;;\u001b\\C");
      expect(visibleLines(restored)).toEqual(visibleLines(original));
      expect(linkAt(restored, 1)).toEqual(linkAt(original, 1));
      expect(linkAt(restored, 2)).toBeUndefined();
    },
  );

  test("restores closed OSC 8 links on visible cells", async () => {
    const { original, restored, restoreAfter } = openScreens(12, 2);
    await restoreAfter(
      "\u001b]8;;https://example.com/one\u001b\\A\u001b]8;;\u001b\\B" +
        "\u001b]8;;https://example.com/two\u001b\\C\u001b]8;;\u001b\\D",
    );
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    for (const column of [0, 1, 2, 3]) {
      expect(linkAt(restored, column)).toEqual(linkAt(original, column));
    }
  });

  test("restores normal-buffer links while the alternate buffer is active", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(
      "\u001b]8;;https://example.com/normal\u001b\\A\u001b]8;;\u001b\\\u001b[?1049hX",
    );
    await writeAll("\u001b[?1049l");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(linkAt(restored, 0)).toEqual(linkAt(original, 0));
  });

  test.each([
    ["plain", "A"],
    ["styled", "\u001b[31mA"],
    ["alternate", "\u001b[?1049hA"],
  ])("restores REP after a %s screen snapshot", async (_name, first) => {
    const { screen, original, restored, writeAll } = openScreens(8, 2);
    const initial = encoder.encode(first);
    await Promise.all([writeScreen(screen, initial), write(original, initial)]);
    const snapshot = screen.snapshot();
    expect(snapshot.precedingJoinState).not.toBe(0);
    await write(restored, snapshot.payload);
    // SAFETY: xterm 6.0.0 stores REP state on its parser. The browser applies this snapshot field.
    const restoredParser = (
      restored as Terminal & {
        _core: { _inputHandler: { _parser: { precedingJoinState: number } } };
      }
    )._core._inputHandler._parser;
    restoredParser.precedingJoinState = snapshot.precedingJoinState;
    await writeAll("\u001b[3b");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test.each([
    ["without a reset", ""],
    ["after DECSTR", "\u001b[!p"],
    ["after RIS", "\u001bc"],
  ])("restores cursor style %s", async (_name, reset) => {
    const { original, restored, restoreAfter } = openScreens(8, 2);
    await restoreAfter(`\u001b[5 q${reset}A`);
    expect(cursorAppearance(restored)).toEqual(cursorAppearance(original));
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test.each([
    ["G0", "\u001b(0"],
    ["G1", "\u001b)0\u000e"],
    ["G1 alternate", "\u001b-0\u000e"],
    ["G2", "\u001b.0\u001bn"],
    ["G3", "\u001b+0\u001bo"],
  ])("keeps %s line drawing active after restore", async (_name, selection) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter(selection);
    await writeAll("qq");
    expect(visibleLines(original)[0]).toStartWith("──");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test.each(["\u001b[!p", "\u001b[?2h"])(
    "keeps the default character set after %s reset",
    async (reset) => {
      const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
      await restoreAfter("\u001b(0" + reset);
      await writeAll("qq");
      expect(visibleLines(original)[0]).toStartWith("qq");
      expect(visibleLines(restored)).toEqual(visibleLines(original));
    },
  );

  test("keeps the saved character set for later cursor restore", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("\u001b(0\u001b7\u001b(B");
    await writeAll("\u001b8q");
    expect(visibleLines(original)[0]).toStartWith("─");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test.each([
    ["ESC 8", "\u001b7\u001b(0\u001b8"],
    ["CSI u", "\u001b[s\u001b(0\u001b[u"],
    ["an alternate screen", "\u001b[?1049h\u001b(0\u001b[?1049l"],
  ])("keeps the active character set after %s restores a saved cursor", async (_name, output) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter(output);
    await writeAll("q\u001b(0q");
    expect(visibleLines(original)[0]).toStartWith("q─");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps each screen buffer's saved character set", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("\u001b(0\u001b[?1049h\u001b(B");
    await writeAll("\u001b8q");
    expect(original.buffer.active.type).toBe("alternate");
    expect(visibleLines(original)[0]).toStartWith("q");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps the normal screen's saved character set when leaving an alternate screen", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("\u001b(0\u001b[?1049h\u001b(BALT");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    await writeAll("\u001b[?1049lq");
    expect(original.buffer.active.type).toBe("normal");
    expect(visibleLines(original)[0]).toStartWith("─");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps the normal cursor when a 47 mode TUI exits after restore", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("ab\u001b[?47hALT");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    await writeAll("\u001b[?47lq");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("restores saved truecolor and text flags used by later TUI output", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("\u001b[1;4;38;2;12;34;56mA\u001b7\u001b[0m");
    await writeAll("\u001b8B");
    const originalCell = original.buffer.active.getLine(0)?.getCell(1);
    const restoredCell = restored.buffer.active.getLine(0)?.getCell(1);
    expect(restoredCell?.getFgColor()).toBe(originalCell?.getFgColor());
    expect(restoredCell?.isBold()).toBe(originalCell?.isBold());
    expect(restoredCell?.isUnderline()).toBe(originalCell?.isUnderline());
  });

  test.each([
    ["double", "\u001b[4:2m", 2],
    ["curly with RGB color", "\u001b[4:3;58;2;12;34;56m", 3],
    ["dotted with palette color", "\u001b[4:4;58;5;123m", 4],
  ])("restores visible %s underline and later text", async (_name, style, expectedStyle) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter(`${style}AB`);
    await writeAll("C");
    for (let column = 0; column < 3; column += 1) {
      const originalCell = underlineAttributes(original.buffer.active.getLine(0)?.getCell(column));
      const restoredCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(column));
      expect(originalCell.style).toBe(expectedStyle);
      expect(restoredCell.style).toBe(expectedStyle);
      expect(restoredCell.color).toBe(originalCell.color);
    }
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("restores underline color set before underline starts", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("\u001b[58;2;12;34;56mA");
    await writeAll("\u001b[4mB");
    const originalCell = underlineAttributes(original.buffer.active.getLine(0)?.getCell(1));
    const restoredCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(1));
    expect(originalCell.color).toBe(0x0c2238);
    expect(restoredCell.color).toBe(originalCell.color);
  });

  test.each([
    ["visible protected cells", '\u001b[1"qA\u001b[0"qB', "\u001b[?2K", "A"],
    ["current protection", '\u001b[1"qA', "B\u001b[?2K", "AB"],
    ["saved cursor protection", '\u001b[1"q\u001b7\u001b[0"qA', "\u001b8B\u001b[?2K", "B"],
    ["alternate screen protection", '\u001b[?1049h\u001b[1"qA\u001b[0"qB', "\u001b[?2K", "A"],
  ])("restores %s for later selective erase", async (_name, initial, continuation, expected) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter(initial);
    await writeAll(continuation);
    expect(visibleLines(original)[0]).toStartWith(expected);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("restores decorated cells in both buffers and their cursors", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("\u001b[4:3;58;2;12;34;56mN\u001b[?1049h\u001b[4:2mALT");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    const alternateCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(1));
    expect(alternateCell.style).toBe(2);
    await writeAll("\u001b[?1049lB");
    const normalCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(0));
    const originalCell = underlineAttributes(original.buffer.active.getLine(0)?.getCell(0));
    expect(normalCell.style).toBe(originalCell.style);
    expect(normalCell.color).toBe(originalCell.color);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("restores pending wrap after a decorated last cell", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(4, 2);
    await restoreAfter("\u001b[4:3mABCD");
    await writeAll("E");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
  });

  test("keeps alternate origin mode when only normal cells need repair", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 4);
    await restoreAfter("\u001b[4:3mN\u001b[?1049h\u001b[0m\u001b[2;3r\u001b[?6h");
    await writeAll("\u001b[1;1HA");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    expect(restored.modes.originMode).toBe(original.modes.originMode);
  });

  test("restores the alternate screen's own saved cursor", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter("\u001b[?1049h\u001b[31mA\u001b7\u001b[0m\u001b[2;1HB");
    await writeAll("\u001b8C");
    expect(restored.buffer.active.type).toBe("alternate");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.getLine(0)?.getCell(1)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(1)?.getFgColor(),
    );
  });

  test("restores a colored screen larger than one MiB", async () => {
    const grid = { columns: 500, rows: 300 };
    const screen = new TerminalScreenState(grid);
    const restored = new Terminal({ cols: grid.columns, rows: grid.rows, allowProposedApi: true });
    const row = Array.from(
      { length: grid.columns },
      (_, index) => `\u001b[38;5;${index % 256}m${String.fromCharCode(33 + (index % 80))}`,
    ).join("");
    const bytes = encoder.encode(
      Array.from({ length: grid.rows }, (_, index) => `\u001b[0m\u001b[${index + 1};1H${row}`).join(
        "",
      ),
    );
    await writeScreen(screen, bytes);
    const snapshot = screen.snapshot();
    expect(snapshot.payload.byteLength).toBeGreaterThan(1024 * 1024);
    await write(restored, snapshot.payload);
    expect(visibleLines(restored)).toEqual(
      Array.from({ length: grid.rows }, () =>
        Array.from({ length: grid.columns }, (_, column) =>
          String.fromCharCode(33 + (column % 80)),
        ).join(""),
      ),
    );
    screen.dispose();
    restored.dispose();
  });

  test("keeps the screen correct across an oversized unfinished OSC string", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter("before\u001b]0;" + "x".repeat(70_000));
    await writeAll("\u0007after");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps the screen correct across an oversized unfinished DCS string", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter("before\u001bPz" + "x".repeat(70_000));
    await writeAll("\u001b\\after");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test.each([
    ["OSC CAN", "\u001b]0;x\u0018"],
    ["OSC SUB", "\u001b]0;x\u001a"],
    ["DCS CAN", "\u001bPz\u0018"],
    ["DCS SUB", "\u001bPz\u001a"],
  ])("restores text after %s cancels a control string", async (_name, sequence) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(`A${sequence}B`);
    await writeAll("C");
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("clears an oversized OSC payload when CAN cancels it", async () => {
    const { original, restored, restoreAfter } = openScreens(12, 2);
    await restoreAfter(`A\u001b]0;${"x".repeat(70_000)}\u0018B`);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test.each(["\n", "\r", "\t"])(
    "restores an unfinished CSI after executing C0 byte %j",
    async (control) => {
      const { original, restored, restoreAfter, writeAll } = openScreens(12, 4);
      await restoreAfter(`A\u001b[1${control}`);
      await writeAll("mB");
      expect(visibleLines(restored)).toEqual(visibleLines(original));
      expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
      expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    },
  );

  test.each([
    ["ESC with LF", "A\u001b\n", "(0B"],
    ["ESC with CR", "A\u001b\r", "(0B"],
    ["ESC with TAB", "A\u001b\t", "(0B"],
    ["ESC intermediate with LF", "A\u001b(\n", "0B"],
    ["ESC intermediate with CR", "A\u001b(\r", "0B"],
    ["ESC intermediate with TAB", "A\u001b(\t", "0B"],
  ])("restores after %s executes a C0 byte", async (_name, first, continuation) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 4);
    await restoreAfter(first);
    await writeAll(continuation);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
  });

  test.each([
    ["ESC", "A\u001b\u001b"],
    ["ESC intermediate", "A\u001b(\u001b"],
  ])("restores after ESC restarts %s", async (_name, first) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(first);
    await writeAll("[31mBC");
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test.each([
    ["OSC", "\u001b]0;x"],
    ["DCS", "\u001bPzx"],
  ])("restores a new CSI after ESC ends %s", async (_name, sequence) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(`A${sequence}\u001b[31mB`);
    await writeAll("C");
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test.each([
    ["ground", ""],
    ["ESC", "\u001b"],
    ["ESC intermediate", "\u001b("],
    ["CSI", "\u001b[31"],
    ["OSC", "\u001b]0;x"],
    ["DCS", "\u001bPzx"],
    ["SOS", "\u001bXx"],
    ["PM", "\u001b^x"],
    ["APC", "\u001b_x"],
  ])("restores a UTF-8 C1 IND from %s", async (_name, prefix) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 3);
    await restoreAfter(new Uint8Array([...encoder.encode(`A${prefix}`), 0xc2, 0x84]));
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    await writeAll("B");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
  });

  test("restores a UTF-8 C1 IND split across writes in CSI", async () => {
    const { screen, original, restored, restoreAfter, writeAll } = openScreens(12, 3);
    const first = new Uint8Array([...encoder.encode("A\u001b[31"), 0xc2]);
    const last = new Uint8Array([0x84]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await restoreAfter(last);
    await writeAll("B");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
  });

  test("restores a split UTF-8 C1 CSI after ESC", async () => {
    const { screen, original, restored, writeAll } = openScreens(12, 2);
    const first = new Uint8Array([0x41, 0x1b, 0xc2]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    const snapshot = screen.snapshot();
    expect(snapshot.payload.slice(-2)).toEqual(new Uint8Array([0x1b, 0xc2]));
    await write(restored, snapshot.payload);
    await writeAll(new Uint8Array([0x9b, 0x33, 0x31, 0x6d, 0x42]));
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("keeps the pending three-byte character after ESC in a reconnect snapshot", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    try {
      const pending = new Uint8Array([0x1b, 0xe2, 0x82]);
      await writeScreen(screen, new Uint8Array([0x41, ...pending]));
      // The client needs these bytes before it can parse the rest of the next write.
      expect(screen.snapshot().payload.slice(-pending.length)).toEqual(pending);
    } finally {
      screen.dispose();
    }
  });

  test("tracks a UTF-8 C1 CSI that replaces an unfinished CSI", async () => {
    const { screen, original, restored, writeAll } = openScreens(12, 2);
    const first = new Uint8Array([...encoder.encode("A\u001b[31"), 0xc2, 0x9b, 0x33, 0x32]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    const snapshot = screen.snapshot();
    expect(new TextDecoder().decode(snapshot.payload)).toEndWith("\u001b[32");
    await write(restored, snapshot.payload);
    await writeAll("mB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps an ordinary split two-byte UTF-8 character", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(new Uint8Array([0x41, 0xc2]));
    await writeAll(new Uint8Array([0xa0, 0x42]));
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("restores after an oversized OSC ends with ESC before a new CSI", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(`A\u001b]0;${"x".repeat(70_000)}\u001b`);
    await writeAll("[31mBC");
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test.each([
    ["CSI", [0xc2, 0x9b, 0x33, 0x31], encoder.encode("mB")],
    ["OSC", [0xc2, 0x9d, 0x30, 0x3b, 0x78], encoder.encode("\u0007B")],
    ["DCS", [0xc2, 0x90, 0x7a, 0x78], encoder.encode("\u001b\\B")],
    ["SOS", [0xc2, 0x98, 0x78], encoder.encode("\u001b\\B")],
    ["PM", [0xc2, 0x9e, 0x78], encoder.encode("\u001b\\B")],
    ["APC", [0xc2, 0x9f, 0x78], encoder.encode("\u001b\\B")],
  ])("restores an unfinished UTF-8 C1 %s control", async (_name, bytes, continuation) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(new Uint8Array([0x41, ...bytes]));
    await writeAll(continuation);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("restores a UTF-8 C1 CSI introducer split across writes", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    await restoreAfter(new Uint8Array([0x41, 0xc2]));
    await writeAll(new Uint8Array([0x9b, 0x33, 0x31, 0x6d, 0x42]));
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test.each([false, true])(
    "restores a split UTF-8 C1 string terminator with discarded payload %s",
    async (oversized) => {
      const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
      const first = encoder.encode(`A\u001b]0;${oversized ? "x".repeat(70_000) : "x"}`);
      await restoreAfter(new Uint8Array([...first, 0xc2]));
      await writeAll(new Uint8Array([0x9c, 0x42]));
      expect(visibleLines(original)[0]).toStartWith("AB");
      expect(visibleLines(restored)).toEqual(visibleLines(original));
      expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    },
  );

  test.each([
    ["OSC", "\u001b]0;"],
    ["DCS", "\u001bPz"],
    ["SOS", "\u001bX"],
    ["PM", "\u001b^"],
    ["APC", "\u001b_"],
  ])("restores UTF-8 C1 CSI after a discarded %s payload", async (_name, intro) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    const prefix = encoder.encode(`A${intro}${"x".repeat(70_000)}`);
    const first = new Uint8Array(prefix.byteLength + 4);
    first.set(prefix);
    first.set([0xc2, 0x9b, 0x33, 0x31], prefix.byteLength);
    await restoreAfter(first);
    await writeAll("mB");
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("restores UTF-8 C1 OSC after a discarded DCS payload", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(12, 2);
    const prefix = encoder.encode(`A\u001bPz${"x".repeat(70_000)}`);
    const first = new Uint8Array(prefix.byteLength + 5);
    first.set(prefix);
    first.set([0xc2, 0x9d, 0x30, 0x3b, 0x78], prefix.byteLength);
    await restoreAfter(first);
    await writeAll("\u0007B");
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
  });

  test("bounds an unfinished long CSI and restores after it ends", async () => {
    const { screen, original, restored, restoreAfter } = openScreens(12, 2);
    const first = encoder.encode("before\u001b[" + "1;".repeat(40_000));
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    expect(() => screen.snapshot()).toThrow("Terminal control sequence is too long to restore");
    await restoreAfter("mafter");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps the latest screen rows after a long log stream", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 3 });
    const restored = new Terminal({ cols: 12, rows: 3, allowProposedApi: true });
    const log = encoder.encode(
      Array.from({ length: 1_000 }, (_, index) => `line ${index}`).join("\r\n"),
    );
    await writeScreen(screen, log);
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toContain("line 999    ");
    expect(visibleLines(restored).join(" ")).not.toContain("line 0");
    screen.dispose();
    restored.dispose();
  });

  test("restores an alternate screen and continues a split CSI sequence", async () => {
    const { screen, original, restored, writeAll } = openScreens(12, 3);
    const initial = encoder.encode("normal\u001b[?1049hALT\u001b[?25l\u001b[31");
    await Promise.all([writeScreen(screen, initial), write(original, initial)]);

    const snapshot = screen.snapshot();
    expect(new TextDecoder().decode(snapshot.payload)).toEndWith("\u001b[?25l\u001b[31");
    await write(restored, snapshot.payload);

    await writeAll("mRED\u001b[0m");
    expect(restored.buffer.active.type).toBe("alternate");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
  });

  test("restores an unfinished UTF-8 character before later bytes", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 2);
    await restoreAfter(new Uint8Array([0x61, 0xe2, 0x82]));
    await writeAll(new Uint8Array([0xac]));
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("continues scrolling inside a TUI scroll region", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 4);
    await restoreAfter(
      "\u001b[?1049h\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[2;3r\u001b[3;1H",
    );
    await writeAll("\nNEW");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps the correct scroll region after entering the alternate screen", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 4);
    await restoreAfter(
      "\u001b[2;3r\u001b[?1049h\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[4;1H",
    );
    await writeAll("\nNEW");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps the correct scroll region after leaving the alternate screen", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 4);
    await restoreAfter(
      "\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[2;3r\u001b[?1049hALT\u001b[?1049l\u001b[3;1H",
    );
    await writeAll("\nNEW");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps origin mode and cursor position inside a scroll region", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 4);
    await restoreAfter(
      "\u001b[?1049h\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[2;3r\u001b[?6h\u001b[2;1H",
    );
    await writeAll("\nNEW");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
  });

  test("restores scroll state after a grid resize", async () => {
    const { screen, original, restored, writeAll } = openScreens(8, 4, 5);
    const first = encoder.encode("\u001b[2;3r\u001b[3;1HABC");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    screen.resize({ columns: 8, rows: 5 });
    original.resize(8, 5);
    await screen.drained();
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    await writeAll("\nNEW");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("keeps idle logs through a one-row resize and a screen restore", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 4 });
    const restored = new Terminal({ cols: 2, rows: 1, scrollback: 2000, allowProposedApi: true });
    await writeScreen(screen, encoder.encode("start log\r\nready\r\n"));

    screen.resize({ columns: 2, rows: 1 });
    await screen.drained();
    await write(restored, screen.snapshot().payload);
    restored.resize(12, 4);
    expect(visibleLines(restored).join("\n")).toContain("start log");
    expect(visibleLines(restored).join("\n")).toContain("ready");

    screen.resize({ columns: 12, rows: 4 });
    await screen.drained();
    const reloaded = new Terminal({ cols: 12, rows: 4, allowProposedApi: true });
    await write(reloaded, screen.snapshot().payload);
    expect(visibleLines(reloaded).join("\n")).toContain("start log");
    expect(visibleLines(reloaded).join("\n")).toContain("ready");
    screen.dispose();
    restored.dispose();
    reloaded.dispose();
  });

  // This test parses and restores an 8 MiB screen, which takes longer on CI workers.
  test("trims old scrollback when a screen restore exceeds the frame limit", async () => {
    const screen = new TerminalScreenState({ columns: 500, rows: 10 });
    const restored = new Terminal({
      cols: 500,
      rows: 10,
      scrollback: 2000,
      allowProposedApi: true,
    });
    try {
      const styledCells = Array.from(
        { length: 490 },
        (_, column) => `\u001b[38;2;${column % 2 ? 255 : 0};0;0;48;2;0;${column % 2 ? 0 : 255};0mX`,
      ).join("");
      const output = Array.from(
        { length: 700 },
        (_, row) => `ROW${String(row).padStart(4, "0")}:` + styledCells + "\r\n",
      ).join("");
      await writeScreen(screen, encoder.encode(output));

      const snapshot = screen.snapshot();
      expect(snapshot.payload.byteLength).toBeLessThanOrEqual(
        TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES - 1024,
      );
      await write(restored, snapshot.payload);
      const retainedLines = Array.from(
        { length: restored.buffer.normal.length },
        (_, row) => restored.buffer.normal.getLine(row)?.translateToString() ?? "",
      );
      expect(retainedLines.some((line) => /^ROW000[01]:/.test(line))).toBe(false);
      expect(retainedLines.some((line) => line.startsWith("ROW0600:"))).toBe(true);
      expect(visibleLines(restored).some((line) => line.startsWith("ROW0699:"))).toBe(true);
    } finally {
      screen.dispose();
      restored.dispose();
    }
  }, 30_000);

  // This test parses an 8 MiB screen with an old row that does not fit in the restore.
  test("keeps small log rows when an older large row exceeds the frame limit", async () => {
    const screen = new TerminalScreenState({ columns: 500, rows: 300 });
    try {
      const richRow = (cells: number) =>
        "\u001b[4:3m" +
        Array.from(
          { length: cells },
          (_, column) =>
            `\u001b[38;2;${column % 2 ? 255 : 0};0;0;48;2;0;${column % 2 ? 0 : 255};0mX`,
        ).join("") +
        "\r\n";
      const logRows = Array.from(
        { length: 1000 },
        (_, row) => `ROW${String(row).padStart(4, "0")}\r\n`,
      ).join("");
      await writeScreen(
        screen,
        encoder.encode(
          richRow(494) +
            "\u001b[0m" +
            logRows +
            "\r\n".repeat(63) +
            richRow(492).repeat(100) +
            richRow(494).repeat(137),
        ),
      );

      const snapshot = screen.snapshot();
      const retainedRows = Array.from(
        new TextDecoder().decode(snapshot.payload).matchAll(/ROW\d{4}/g),
        (match) => match[0],
      );
      expect(snapshot.payload.byteLength).toBeLessThanOrEqual(
        TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES - 1024,
      );
      expect(retainedRows).toHaveLength(1000);
      expect(retainedRows[0]).toBe("ROW0000");
      expect(retainedRows.at(-1)).toBe("ROW0999");
    } finally {
      screen.dispose();
    }
  }, 30_000);

  test("rejects a screen restore when the visible rows exceed the frame limit", async () => {
    const screen = new TerminalScreenState({ columns: 500, rows: 300 });
    try {
      const styledCells = Array.from(
        { length: 499 },
        (_, column) => `\u001b[38;2;${column % 2 ? 255 : 0};0;0;48;2;0;${column % 2 ? 0 : 255};0mX`,
      ).join("");
      await writeScreen(screen, encoder.encode(("\u001b[4:3m" + styledCells + "\r\n").repeat(300)));

      expect(() => screen.snapshot()).toThrow(
        "Terminal screen is too large to restore. Resize the terminal and reconnect.",
      );
    } finally {
      screen.dispose();
    }
  });

  test.each([
    ["continues a line that ends at the right edge", 4, 2, "ABCD", "E"],
    ["continues a saved cursor at the right edge", 4, 2, "ABCD\u001b7\u001b[2;1HX", "\u001b8E"],
    [
      "keeps a pending line wrap while restoring a saved cursor",
      4,
      3,
      "X\u001b7\u001b[2;1HABCD",
      "E",
    ],
    ["keeps a pending line wrap after a wide final cell", 4, 3, "X\u001b7\u001b[2;3H界", "E"],
    ["restores a saved cursor used by later TUI output", 8, 3, "A\u001b7\u001b[2;1HB", "\u001b8C"],
    [
      "keeps custom tab stops for later TUI output",
      16,
      2,
      "\u001b[3g\u001b[1;5H\u001bH\u001b[1;1H",
      "\tX",
    ],
  ])("%s", async (_name, columns, rows, first, next) => {
    const { original, restored, restoreAfter, writeAll } = openScreens(columns, rows);
    await restoreAfter(first);
    await writeAll(next);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });

  test("restores a pending wrap from the current viewport after scrollback", async () => {
    const grid = { columns: 4, rows: 2 };
    const screen = new TerminalScreenState(grid);
    const original = new Terminal({ cols: 4, rows: 2, scrollback: 2000, allowProposedApi: true });
    const restored = new Terminal({ cols: 4, rows: 2, scrollback: 2000, allowProposedApi: true });
    // Custom tabs require cursor repair after the screen is serialized.
    const first = encoder.encode("\u001b[3gOLD1\r\nOLD2\r\nNOW1\r\nLAST");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    expect(original.buffer.active.viewportY).toBeGreaterThan(0);

    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));

    const next = encoder.encode("!");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores the color saved with the cursor", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 3);
    await restoreAfter("\u001b[31mA\u001b7\u001b[32m\u001b[2;1HB");
    await writeAll("\u001b8C");
    expect(restored.buffer.active.getLine(0)?.getCell(1)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(1)?.getFgColor(),
    );
  });

  test("keeps the restored color through another reconnect", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(8, 3);
    await restoreAfter("\u001b[31mA\u001b7\u001b[32m\u001b[2;1HB\u001b8C");
    await writeAll("D");
    expect(restored.buffer.active.getLine(0)?.getCell(2)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(2)?.getFgColor(),
    );
  });

  test("keeps both buffers' tab stops when restoring the alternate screen", async () => {
    const { original, restored, restoreAfter, writeAll } = openScreens(16, 2);
    await restoreAfter(
      "\u001b[3g\u001b[1;5H\u001bH\u001b[1;1H" +
        "\u001b[?1049h\u001b[3g\u001b[1;7H\u001bH\u001b[1;1H",
    );

    await writeAll("\tA");
    expect(visibleLines(restored)).toEqual(visibleLines(original));

    await writeAll("\u001b[?1049l\u001b[1;1H\tB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
  });
});

import { describe, expect, test } from "bun:test";
import { TERMINAL_PROTOCOL_MAX_MESSAGE_BYTES } from "@openducktor/contracts";
import { Terminal } from "@xterm/headless";
import type { IBufferCell } from "@xterm/headless";
import { TerminalScreenState } from "./terminal-screen-state";

const encoder = new TextEncoder();
const write = (terminal: Terminal, data: Uint8Array): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve));
const writeScreen = (screen: TerminalScreenState, data: Uint8Array): Promise<void> =>
  new Promise((resolve) => screen.write(data, resolve));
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
      const screen = new TerminalScreenState({ columns: 12, rows: 2 });
      const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
      const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
      const first = encoder.encode(
        `${buffer === "alternate" ? "\u001b[?1049h" : ""}\u001b]8;id=active;https://example.com/active\u001b\\A`,
      );
      await Promise.all([writeScreen(screen, first), write(original, first)]);
      await write(restored, screen.snapshot().payload);
      expect(linkAt(restored, 0)).toEqual(linkAt(original, 0));
      const next = encoder.encode("B\u001b]8;;\u001b\\C");
      await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
      expect(visibleLines(restored)).toEqual(visibleLines(original));
      expect(linkAt(restored, 1)).toEqual(linkAt(original, 1));
      expect(linkAt(restored, 2)).toBeUndefined();
      screen.dispose();
      original.dispose();
      restored.dispose();
    },
  );

  test("restores closed OSC 8 links on visible cells", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode(
      "\u001b]8;;https://example.com/one\u001b\\A\u001b]8;;\u001b\\B" +
        "\u001b]8;;https://example.com/two\u001b\\C\u001b]8;;\u001b\\D",
    );
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    for (const column of [0, 1, 2, 3]) {
      expect(linkAt(restored, column)).toEqual(linkAt(original, column));
    }
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores normal-buffer links while the alternate buffer is active", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode(
      "\u001b]8;;https://example.com/normal\u001b\\A\u001b]8;;\u001b\\\u001b[?1049hX",
    );
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\u001b[?1049l");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(linkAt(restored, 0)).toEqual(linkAt(original, 0));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["plain", "A"],
    ["styled", "\u001b[31mA"],
    ["alternate", "\u001b[?1049hA"],
  ])("restores REP after a %s screen snapshot", async (_name, first) => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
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
    const continuation = encoder.encode("\u001b[3b");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["without a reset", ""],
    ["after DECSTR", "\u001b[!p"],
    ["after RIS", "\u001bc"],
  ])("restores cursor style %s", async (_name, reset) => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode(`\u001b[5 q${reset}A`);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    expect(cursorAppearance(restored)).toEqual(cursorAppearance(original));
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["G0", "\u001b(0"],
    ["G1", "\u001b)0\u000e"],
    ["G1 alternate", "\u001b-0\u000e"],
    ["G2", "\u001b.0\u001bn"],
    ["G3", "\u001b+0\u001bo"],
  ])("keeps %s line drawing active after restore", async (_name, selection) => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode(selection);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("qq");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("──");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each(["\u001b[!p", "\u001b[?2h"])(
    "keeps the default character set after %s reset",
    async (reset) => {
      const screen = new TerminalScreenState({ columns: 8, rows: 2 });
      const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
      const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
      const first = encoder.encode("\u001b(0" + reset);
      await Promise.all([writeScreen(screen, first), write(original, first)]);
      await write(restored, screen.snapshot().payload);
      const continuation = encoder.encode("qq");
      await Promise.all([
        writeScreen(screen, continuation),
        write(original, continuation),
        write(restored, continuation),
      ]);
      expect(visibleLines(original)[0]).toStartWith("qq");
      expect(visibleLines(restored)).toEqual(visibleLines(original));
      screen.dispose();
      original.dispose();
      restored.dispose();
    },
  );

  test("keeps the saved character set for later cursor restore", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b(0\u001b7\u001b(B");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b8q");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("─");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["ESC 8", "\u001b7\u001b(0\u001b8"],
    ["CSI u", "\u001b[s\u001b(0\u001b[u"],
    ["an alternate screen", "\u001b[?1049h\u001b(0\u001b[?1049l"],
  ])("keeps the active character set after %s restores a saved cursor", async (_name, output) => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode(output);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("q\u001b(0q");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("q─");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps each screen buffer's saved character set", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b(0\u001b[?1049h\u001b(B");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b8q");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(original.buffer.active.type).toBe("alternate");
    expect(visibleLines(original)[0]).toStartWith("q");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps the normal screen's saved character set when leaving an alternate screen", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b(0\u001b[?1049h\u001b(BALT");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    const continuation = encoder.encode("\u001b[?1049lq");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(original.buffer.active.type).toBe("normal");
    expect(visibleLines(original)[0]).toStartWith("─");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps the normal cursor when a 47 mode TUI exits after restore", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("ab\u001b[?47hALT");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    const continuation = encoder.encode("\u001b[?47lq");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores after a long colored log with no saved cursor", async () => {
    const screen = new TerminalScreenState({ columns: 80, rows: 24 });
    const bytes = encoder.encode("\u001b[31m".repeat(16_000));
    await writeScreen(screen, bytes);
    expect(() => screen.snapshot()).not.toThrow();
    screen.dispose();
  });

  test("restores after repeated SGR resets with a saved cursor", async () => {
    const screen = new TerminalScreenState({ columns: 80, rows: 24 });
    const original = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    const restored = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    const bytes = encoder.encode("\u001b[31mA\u001b7" + "\u001b[32m\u001b[0m".repeat(16_000));
    await Promise.all([writeScreen(screen, bytes), write(original, bytes)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b8B");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.getLine(0)?.getCell(1)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(1)?.getFgColor(),
    );
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps saved and current colors after many changes without a reset", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const bytes = encoder.encode("\u001b[31mA\u001b7" + "\u001b[32m\u001b[34m".repeat(16_000));
    await Promise.all([writeScreen(screen, bytes), write(original, bytes)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b8B");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(restored.buffer.active.getLine(0)?.getCell(1)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(1)?.getFgColor(),
    );
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores saved truecolor and text flags used by later TUI output", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b[1;4;38;2;12;34;56mA\u001b7\u001b[0m");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b8B");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    const originalCell = original.buffer.active.getLine(0)?.getCell(1);
    const restoredCell = restored.buffer.active.getLine(0)?.getCell(1);
    expect(restoredCell?.getFgColor()).toBe(originalCell?.getFgColor());
    expect(restoredCell?.isBold()).toBe(originalCell?.isBold());
    expect(restoredCell?.isUnderline()).toBe(originalCell?.isUnderline());
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["double", "\u001b[4:2m", 2],
    ["curly with RGB color", "\u001b[4:3;58;2;12;34;56m", 3],
    ["dotted with palette color", "\u001b[4:4;58;5;123m", 4],
  ])("restores visible %s underline and later text", async (_name, style, expectedStyle) => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode(`${style}AB`);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("C");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    for (let column = 0; column < 3; column += 1) {
      const originalCell = underlineAttributes(original.buffer.active.getLine(0)?.getCell(column));
      const restoredCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(column));
      expect(originalCell.style).toBe(expectedStyle);
      expect(restoredCell.style).toBe(expectedStyle);
      expect(restoredCell.color).toBe(originalCell.color);
    }
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores underline color set before underline starts", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b[58;2;12;34;56mA");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b[4mB");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    const originalCell = underlineAttributes(original.buffer.active.getLine(0)?.getCell(1));
    const restoredCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(1));
    expect(originalCell.color).toBe(0x0c2238);
    expect(restoredCell.color).toBe(originalCell.color);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["visible protected cells", '\u001b[1"qA\u001b[0"qB', "\u001b[?2K", "A"],
    ["current protection", '\u001b[1"qA', "B\u001b[?2K", "AB"],
    ["saved cursor protection", '\u001b[1"q\u001b7\u001b[0"qA', "\u001b8B\u001b[?2K", "B"],
    ["alternate screen protection", '\u001b[?1049h\u001b[1"qA\u001b[0"qB', "\u001b[?2K", "A"],
  ])("restores %s for later selective erase", async (_name, initial, continuation, expected) => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode(initial);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode(continuation);
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(original)[0]).toStartWith(expected);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores decorated cells in both buffers and their cursors", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b[4:3;58;2;12;34;56mN\u001b[?1049h\u001b[4:2mALT");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    const alternateCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(1));
    expect(alternateCell.style).toBe(2);
    const continuation = encoder.encode("\u001b[?1049lB");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    const normalCell = underlineAttributes(restored.buffer.active.getLine(0)?.getCell(0));
    const originalCell = underlineAttributes(original.buffer.active.getLine(0)?.getCell(0));
    expect(normalCell.style).toBe(originalCell.style);
    expect(normalCell.color).toBe(originalCell.color);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores pending wrap after a decorated last cell", async () => {
    const screen = new TerminalScreenState({ columns: 4, rows: 2 });
    const original = new Terminal({ cols: 4, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 4, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b[4:3mABCD");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("E");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps alternate origin mode when only normal cells need repair", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 4 });
    const original = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const first = encoder.encode("\u001b[4:3mN\u001b[?1049h\u001b[0m\u001b[2;3r\u001b[?6h");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b[1;1HA");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    expect(restored.modes.originMode).toBe(original.modes.originMode);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores the alternate screen's own saved cursor", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b[?1049h\u001b[31mA\u001b7\u001b[0m\u001b[2;1HB");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b8C");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(restored.buffer.active.type).toBe("alternate");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.getLine(0)?.getCell(1)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(1)?.getFgColor(),
    );
    screen.dispose();
    original.dispose();
    restored.dispose();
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
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode("before\u001b]0;" + "x".repeat(70_000));
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u0007after");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps the screen correct across an oversized unfinished DCS string", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode("before\u001bPz" + "x".repeat(70_000));
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u001b\\after");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["OSC CAN", "\u001b]0;x\u0018"],
    ["OSC SUB", "\u001b]0;x\u001a"],
    ["DCS CAN", "\u001bPz\u0018"],
    ["DCS SUB", "\u001bPz\u001a"],
  ])("restores text after %s cancels a control string", async (_name, sequence) => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode(`A${sequence}B`);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("C");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("clears an oversized OSC payload when CAN cancels it", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode(`A\u001b]0;${"x".repeat(70_000)}\u0018B`);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each(["\n", "\r", "\t"])(
    "restores an unfinished CSI after executing C0 byte %j",
    async (control) => {
      const screen = new TerminalScreenState({ columns: 12, rows: 4 });
      const original = new Terminal({ cols: 12, rows: 4, allowProposedApi: true });
      const restored = new Terminal({ cols: 12, rows: 4, allowProposedApi: true });
      const first = encoder.encode(`A\u001b[1${control}`);
      await Promise.all([writeScreen(screen, first), write(original, first)]);
      await write(restored, screen.snapshot().payload);
      const continuation = encoder.encode("mB");
      await Promise.all([
        writeScreen(screen, continuation),
        write(original, continuation),
        write(restored, continuation),
      ]);
      expect(visibleLines(restored)).toEqual(visibleLines(original));
      expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
      expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
      screen.dispose();
      original.dispose();
      restored.dispose();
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
    const screen = new TerminalScreenState({ columns: 12, rows: 4 });
    const original = new Terminal({ cols: 12, rows: 4, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 4, allowProposedApi: true });
    const bytes = encoder.encode(first);
    await Promise.all([writeScreen(screen, bytes), write(original, bytes)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode(continuation);
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["ESC", "A\u001b\u001b"],
    ["ESC intermediate", "A\u001b(\u001b"],
  ])("restores after ESC restarts %s", async (_name, first) => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const bytes = encoder.encode(first);
    await Promise.all([writeScreen(screen, bytes), write(original, bytes)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("[31mBC");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["OSC", "\u001b]0;x"],
    ["DCS", "\u001bPzx"],
  ])("restores a new CSI after ESC ends %s", async (_name, sequence) => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode(`A${sequence}\u001b[31mB`);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("C");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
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
    const screen = new TerminalScreenState({ columns: 12, rows: 3 });
    const original = new Terminal({ cols: 12, rows: 3, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 3, allowProposedApi: true });
    const first = new Uint8Array([...encoder.encode(`A${prefix}`), 0xc2, 0x84]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    const continuation = encoder.encode("B");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores a UTF-8 C1 IND split across writes in CSI", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 3 });
    const original = new Terminal({ cols: 12, rows: 3, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 3, allowProposedApi: true });
    const first = new Uint8Array([...encoder.encode("A\u001b[31"), 0xc2]);
    const last = new Uint8Array([0x84]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await Promise.all([writeScreen(screen, last), write(original, last)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("B");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores a split UTF-8 C1 CSI after ESC", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = new Uint8Array([0x41, 0x1b, 0xc2]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    const snapshot = screen.snapshot();
    expect(snapshot.payload.slice(-2)).toEqual(new Uint8Array([0x1b, 0xc2]));
    await write(restored, snapshot.payload);
    const next = new Uint8Array([0x9b, 0x33, 0x31, 0x6d, 0x42]);
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["two-byte character", [0xc2]],
    ["three-byte character", [0xe2, 0x82]],
  ])("keeps the pending %s after ESC in a reconnect snapshot", async (_name, lead) => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    try {
      const pending = new Uint8Array([0x1b, ...lead]);
      await writeScreen(screen, new Uint8Array([0x41, ...pending]));
      // The client needs these bytes before it can parse the rest of the next write.
      expect(screen.snapshot().payload.slice(-pending.length)).toEqual(pending);
    } finally {
      screen.dispose();
    }
  });

  test("tracks a UTF-8 C1 CSI that replaces an unfinished CSI", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = new Uint8Array([...encoder.encode("A\u001b[31"), 0xc2, 0x9b, 0x33, 0x32]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    const snapshot = screen.snapshot();
    expect(new TextDecoder().decode(snapshot.payload)).toEndWith("\u001b[32");
    await write(restored, snapshot.payload);
    const continuation = encoder.encode("mB");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps an ordinary split two-byte UTF-8 character", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = new Uint8Array([0x41, 0xc2]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = new Uint8Array([0xa0, 0x42]);
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores after an oversized OSC ends with ESC before a new CSI", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode(`A\u001b]0;${"x".repeat(70_000)}\u001b`);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("[31mBC");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("ABC");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([
    ["CSI", [0xc2, 0x9b, 0x33, 0x31], encoder.encode("mB")],
    ["OSC", [0xc2, 0x9d, 0x30, 0x3b, 0x78], encoder.encode("\u0007B")],
    ["DCS", [0xc2, 0x90, 0x7a, 0x78], encoder.encode("\u001b\\B")],
    ["SOS", [0xc2, 0x98, 0x78], encoder.encode("\u001b\\B")],
    ["PM", [0xc2, 0x9e, 0x78], encoder.encode("\u001b\\B")],
    ["APC", [0xc2, 0x9f, 0x78], encoder.encode("\u001b\\B")],
  ])("restores an unfinished UTF-8 C1 %s control", async (_name, bytes, continuation) => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = new Uint8Array([0x41, ...bytes]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores a UTF-8 C1 CSI introducer split across writes", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = new Uint8Array([0x41, 0xc2]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = new Uint8Array([0x9b, 0x33, 0x31, 0x6d, 0x42]);
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test.each([false, true])(
    "restores a split UTF-8 C1 string terminator with discarded payload %s",
    async (oversized) => {
      const screen = new TerminalScreenState({ columns: 12, rows: 2 });
      const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
      const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
      const first = encoder.encode(`A\u001b]0;${oversized ? "x".repeat(70_000) : "x"}`);
      const split = new Uint8Array([...first, 0xc2]);
      await Promise.all([writeScreen(screen, split), write(original, split)]);
      await write(restored, screen.snapshot().payload);
      const continuation = new Uint8Array([0x9c, 0x42]);
      await Promise.all([
        writeScreen(screen, continuation),
        write(original, continuation),
        write(restored, continuation),
      ]);
      expect(visibleLines(original)[0]).toStartWith("AB");
      expect(visibleLines(restored)).toEqual(visibleLines(original));
      expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
      screen.dispose();
      original.dispose();
      restored.dispose();
    },
  );

  test.each([
    ["OSC", "\u001b]0;"],
    ["DCS", "\u001bPz"],
    ["SOS", "\u001bX"],
    ["PM", "\u001b^"],
    ["APC", "\u001b_"],
  ])("restores UTF-8 C1 CSI after a discarded %s payload", async (_name, intro) => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const prefix = encoder.encode(`A${intro}${"x".repeat(70_000)}`);
    const first = new Uint8Array(prefix.byteLength + 4);
    first.set(prefix);
    first.set([0xc2, 0x9b, 0x33, 0x31], prefix.byteLength);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("mB");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores UTF-8 C1 OSC after a discarded DCS payload", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const prefix = encoder.encode(`A\u001bPz${"x".repeat(70_000)}`);
    const first = new Uint8Array(prefix.byteLength + 5);
    first.set(prefix);
    first.set([0xc2, 0x9d, 0x30, 0x3b, 0x78], prefix.byteLength);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const continuation = encoder.encode("\u0007B");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(visibleLines(original)[0]).toStartWith("AB");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("bounds an unfinished long CSI and restores after it ends", async () => {
    const screen = new TerminalScreenState({ columns: 12, rows: 2 });
    const original = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 12, rows: 2, allowProposedApi: true });
    const first = encoder.encode("before\u001b[" + "1;".repeat(40_000));
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    expect(() => screen.snapshot()).toThrow("Terminal control sequence is too long to restore");
    const continuation = encoder.encode("mafter");
    await Promise.all([writeScreen(screen, continuation), write(original, continuation)]);
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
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
    const grid = { columns: 12, rows: 3 };
    const screen = new TerminalScreenState(grid);
    const original = new Terminal({ cols: grid.columns, rows: grid.rows, allowProposedApi: true });
    const restored = new Terminal({ cols: grid.columns, rows: grid.rows, allowProposedApi: true });
    const initial = encoder.encode("normal\u001b[?1049hALT\u001b[?25l\u001b[31");
    await Promise.all([writeScreen(screen, initial), write(original, initial)]);

    const snapshot = screen.snapshot();
    expect(new TextDecoder().decode(snapshot.payload)).toEndWith("\u001b[?25l\u001b[31");
    await write(restored, snapshot.payload);

    const continuation = encoder.encode("mRED\u001b[0m");
    await Promise.all([
      writeScreen(screen, continuation),
      write(original, continuation),
      write(restored, continuation),
    ]);
    expect(restored.buffer.active.type).toBe("alternate");
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorX).toBe(original.buffer.active.cursorX);
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores an unfinished UTF-8 character before later bytes", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 2 });
    const original = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 2, allowProposedApi: true });
    const first = new Uint8Array([0x61, 0xe2, 0x82]);
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const last = new Uint8Array([0xac]);
    await Promise.all([writeScreen(screen, last), write(original, last), write(restored, last)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("continues scrolling inside a TUI scroll region", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 4 });
    const original = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const first = encoder.encode(
      "\u001b[?1049h\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[2;3r\u001b[3;1H",
    );
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\nNEW");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps the correct scroll region after entering the alternate screen", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 4 });
    const original = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const first = encoder.encode(
      "\u001b[2;3r\u001b[?1049h\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[4;1H",
    );
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\nNEW");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps the correct scroll region after leaving the alternate screen", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 4 });
    const original = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const first = encoder.encode(
      "\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[2;3r\u001b[?1049hALT\u001b[?1049l\u001b[3;1H",
    );
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\nNEW");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps origin mode and cursor position inside a scroll region", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 4 });
    const original = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const first = encoder.encode(
      "\u001b[?1049h\u001b[1;1H11111111\u001b[2;1H22222222\u001b[3;1H33333333\u001b[4;1H44444444\u001b[2;3r\u001b[?6h\u001b[2;1H",
    );
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\nNEW");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    expect(restored.buffer.active.cursorY).toBe(original.buffer.active.cursorY);
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores scroll state after a grid resize", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 4 });
    const original = new Terminal({ cols: 8, rows: 4, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 5, allowProposedApi: true });
    const first = encoder.encode("\u001b[2;3r\u001b[3;1HABC");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    screen.resize({ columns: 8, rows: 5 });
    original.resize(8, 5);
    await screen.drained();
    await write(restored, screen.snapshot().payload);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    const next = encoder.encode("\nNEW");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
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

  test("continues a line that ends at the right edge", async () => {
    const screen = new TerminalScreenState({ columns: 4, rows: 2 });
    const original = new Terminal({ cols: 4, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 4, rows: 2, allowProposedApi: true });
    const first = encoder.encode("ABCD");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("E");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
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

  test("continues a saved cursor at the right edge", async () => {
    const screen = new TerminalScreenState({ columns: 4, rows: 2 });
    const original = new Terminal({ cols: 4, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 4, rows: 2, allowProposedApi: true });
    const first = encoder.encode("ABCD\u001b7\u001b[2;1HX");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\u001b8E");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps a pending line wrap while restoring a saved cursor", async () => {
    const screen = new TerminalScreenState({ columns: 4, rows: 3 });
    const original = new Terminal({ cols: 4, rows: 3, allowProposedApi: true });
    const restored = new Terminal({ cols: 4, rows: 3, allowProposedApi: true });
    const first = encoder.encode("X\u001b7\u001b[2;1HABCD");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("E");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps a pending line wrap after a wide final cell", async () => {
    const screen = new TerminalScreenState({ columns: 4, rows: 3 });
    const original = new Terminal({ cols: 4, rows: 3, allowProposedApi: true });
    const restored = new Terminal({ cols: 4, rows: 3, allowProposedApi: true });
    const first = encoder.encode("X\u001b7\u001b[2;3H界");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("E");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores a saved cursor used by later TUI output", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 3 });
    const original = new Terminal({ cols: 8, rows: 3, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 3, allowProposedApi: true });
    const first = encoder.encode("A\u001b7\u001b[2;1HB");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\u001b8C");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("restores the color saved with the cursor", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 3 });
    const original = new Terminal({ cols: 8, rows: 3, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 3, allowProposedApi: true });
    const first = encoder.encode("\u001b[31mA\u001b7\u001b[32m\u001b[2;1HB");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\u001b8C");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(restored.buffer.active.getLine(0)?.getCell(1)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(1)?.getFgColor(),
    );
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps the restored color through another reconnect", async () => {
    const screen = new TerminalScreenState({ columns: 8, rows: 3 });
    const original = new Terminal({ cols: 8, rows: 3, allowProposedApi: true });
    const restored = new Terminal({ cols: 8, rows: 3, allowProposedApi: true });
    const first = encoder.encode("\u001b[31mA\u001b7\u001b[32m\u001b[2;1HB\u001b8C");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("D");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(restored.buffer.active.getLine(0)?.getCell(2)?.getFgColor()).toBe(
      original.buffer.active.getLine(0)?.getCell(2)?.getFgColor(),
    );
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps custom tab stops for later TUI output", async () => {
    const screen = new TerminalScreenState({ columns: 16, rows: 2 });
    const original = new Terminal({ cols: 16, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 16, rows: 2, allowProposedApi: true });
    const first = encoder.encode("\u001b[3g\u001b[1;5H\u001bH\u001b[1;1H");
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);
    const next = encoder.encode("\tX");
    await Promise.all([writeScreen(screen, next), write(original, next), write(restored, next)]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });

  test("keeps both buffers' tab stops when restoring the alternate screen", async () => {
    const screen = new TerminalScreenState({ columns: 16, rows: 2 });
    const original = new Terminal({ cols: 16, rows: 2, allowProposedApi: true });
    const restored = new Terminal({ cols: 16, rows: 2, allowProposedApi: true });
    const first = encoder.encode(
      "\u001b[3g\u001b[1;5H\u001bH\u001b[1;1H" +
        "\u001b[?1049h\u001b[3g\u001b[1;7H\u001bH\u001b[1;1H",
    );
    await Promise.all([writeScreen(screen, first), write(original, first)]);
    await write(restored, screen.snapshot().payload);

    const alternateTab = encoder.encode("\tA");
    await Promise.all([
      writeScreen(screen, alternateTab),
      write(original, alternateTab),
      write(restored, alternateTab),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));

    const normalTab = encoder.encode("\u001b[?1049l\u001b[1;1H\tB");
    await Promise.all([
      writeScreen(screen, normalTab),
      write(original, normalTab),
      write(restored, normalTab),
    ]);
    expect(visibleLines(restored)).toEqual(visibleLines(original));
    screen.dispose();
    original.dispose();
    restored.dispose();
  });
});

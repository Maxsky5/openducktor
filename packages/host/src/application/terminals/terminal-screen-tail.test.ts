import { describe, expect, spyOn, test } from "bun:test";
import { TerminalScreenTail } from "./terminal-screen-tail";

const encoder = new TextEncoder();
const decodesOf = (...chunks: string[]): number => {
  const tail = new TerminalScreenTail();
  const data = chunks.map((chunk) => encoder.encode(chunk));
  const decode = spyOn(TextDecoder.prototype, "decode");
  try {
    for (const chunk of data) tail.accept(chunk);
    return decode.mock.calls.length;
  } finally {
    decode.mockRestore();
  }
};

describe("TerminalScreenTail", () => {
  test.each([
    ["a color", ["\u001b[1;38;5;12mred\u001b[0m"]],
    ["a color split over writes", ["\u001b[3", "1m"]],
    ["a color with a C1 introducer", ["\u009b31m"]],
    ["a private sequence that ends in m", ["\u001b[>4;1m\u001b[?4m"]],
    ["an erase", ["\u001b[2J\u001b[K"]],
    ["a cursor move", ["\u001b[12;40H\u001b[2A\u001b[G"]],
  ])("does not decode %s", (_name, chunks) => {
    expect(decodesOf(...chunks)).toBe(0);
  });

  test.each([
    ["a mode change", "\u001b[?25h"],
    ["a cursor style", "\u001b[4 q"],
    ["a saved cursor", "\u001b[s"],
    ["a soft reset", "\u001b[!p"],
  ])("decodes %s once", (_name, sequence) => {
    expect(decodesOf(sequence)).toBe(1);
  });
});

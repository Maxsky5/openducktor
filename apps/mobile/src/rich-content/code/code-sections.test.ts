import { expect, test } from "bun:test";
import { streamedCodeSections } from "./code-sections";

const completeSection = Array.from({ length: 64 }, (_, index) =>
  index === 11 ? "" : `const value${index} = "${"x".repeat(390)}";`,
).join("\n");

test.each(["\n", "\r\n", "\r"])("keeps all lines around a %j section break", (ending) => {
  const start = completeSection.length + ending.length;
  expect(streamedCodeSections(completeSection + ending)).toEqual([
    { start: 0, text: completeSection },
    { start, text: "" },
  ]);
  expect(streamedCodeSections(completeSection + ending + "const tail = true;")).toEqual([
    { start: 0, text: completeSection },
    { start, text: "const tail = true;" },
  ]);
});

test("keeps short code and a long single line in one text view", () => {
  expect(streamedCodeSections("line\n".repeat(65))).toBeNull();
  expect(streamedCodeSections("x".repeat(25_000))).toBeNull();
});

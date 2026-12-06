import { describe, expect, test } from "bun:test";
import { alignTextRange } from "./text-alignment";

/** The text that `alignTextRange` finds in `target` for the `occurrence` of `quote` in `source`. */
const aligned = (source: string, quote: string, occurrence: number, target: string) => {
  let start = -1;
  for (let count = 0; count <= occurrence; count += 1) start = source.indexOf(quote, start + 1);
  const range = alignTextRange(source, { start, end: start + quote.length }, target);
  return range === null ? null : { text: target.slice(range.start, range.end), start: range.start };
};

describe("alignTextRange", () => {
  test("finds a repeated sentence after labels that only the page shows", () => {
    const source = "Compute . Read the note.\nCheck the note.";
    const target = "Compute .1 [Check the note.] Read the note.\nCheck the note.";
    expect(aligned(source, "Check the note.", 0, target)).toEqual({
      text: "Check the note.",
      start: target.lastIndexOf("Check the note."),
    });
  });

  test("skips math source that the page draws as a picture", () => {
    // The page draws the math as a picture and adds the language label of the code block.
    const source = "Compute x^2 + y^2. Print it: echo ready Run bash.\nCheck bash.";
    const target = "Compute . Print it: bash echo ready Run bash.\nCheck bash.";
    const result = aligned(source, "bash", 1, target);
    expect(result?.start).toBe(target.lastIndexOf("bash"));
  });

  test("pairs again where math source and a page label meet", () => {
    const source = "Area x^2 Run bash. Check bash.";
    const target = "Area 1 Run bash. Check bash.";
    expect(aligned(source, "bash", 1, target)?.start).toBe(target.lastIndexOf("bash"));
  });

  test("ignores whitespace that the renderers break in other places", () => {
    const source = "First step.\n\nSecond step.";
    const target = "First step. Second  step.";
    expect(aligned(source, "step.\n\nSecond", 0, target)?.text).toBe("step. Second");
  });

  test("gives no range for a passage that the page does not show", () => {
    const source = "Intro text here. A passage that only the app has. The end of it all.";
    const target = "Intro text here. The end of it all.";
    expect(aligned(source, "only the app has", 0, target)).toBeNull();
  });

  test("finds each occurrence in a long plan with decoy labels and math", () => {
    const steps = Array.from({ length: 101 }, (_, index) => {
      if (index % 10 === 5) return "Check the result.";
      if (index % 25 === 3) return "Draw it.";
      if (index % 17 === 0) return "Area x^2 of it.";
      return `Step ${index + 1}.`;
    });
    const source = steps.join("\n");
    // The page draws the math as a picture, and shows an image label that repeats the sentence.
    const target = steps
      .map((step) =>
        step === "Draw it."
          ? "Draw it. [Check the result.]"
          : step === "Area x^2 of it."
            ? "Area 1 of it."
            : step,
      )
      .join(" ");
    const visible: number[] = [];
    for (let at = target.indexOf("Check the result."); at >= 0;) {
      if (target[at - 1] !== "[") visible.push(at);
      at = target.indexOf("Check the result.", at + 1);
    }
    expect(visible).toHaveLength(10);
    for (const [occurrence, start] of visible.entries()) {
      expect(aligned(source, "Check the result.", occurrence, target)).toEqual({
        text: "Check the result.",
        start,
      });
    }
  });
});

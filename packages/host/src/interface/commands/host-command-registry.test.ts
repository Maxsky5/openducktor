import { describe, expect, test } from "bun:test";
import { parseHostCommandName } from "./host-command-registry";

describe("parseHostCommandName", () => {
  test("parses known commands and rejects unknown commands", () => {
    expect(parseHostCommandName("tasks_list")).toBe("tasks_list");
    expect(() => parseHostCommandName("missing_command")).toThrow(
      "Unknown OpenDucktor host command: missing_command",
    );
  });
});

import { describe, expect, test } from "bun:test";
import { parse } from "jsonc-parser/lib/esm/main.js";
import { appendJsonArrayItem, editJsonDocument } from "./jsonc-edits";
import { parseMarkdownDocument, parseTomlDocument } from "./native-documents";

const docs = `  // docs server
  "docs": {
    "type": "remote"
  }`;
const servers = `{\n${docs},\n  "other": {\n    "type": "remote"\n  }\n}\n`;

describe("JSONC edits", () => {
  test("removes a member and keeps the other members with their comments", () => {
    expect(editJsonDocument(servers, ["other"], undefined)).toBe(`{\n${docs}\n}\n`);
  });

  test("sets a member and keeps the other members with their comments", () => {
    const added = editJsonDocument(servers, ["new"], { type: "local" });
    expect(added).toStartWith(`{\n${docs},\n`);
    expect(parse(added).new).toEqual({ type: "local" });
  });

  test("removes the last item of an array on one line", () => {
    expect(editJsonDocument('{"p":[1, 22]}', ["p", 1], undefined)).toBe('{"p":[1]}');
  });

  test("appends an array item and creates a missing array", () => {
    const text = '{\n  "policies": [\n    // keep a\n    { "a": 1 }\n  ]\n}\n';
    const appended = appendJsonArrayItem(text, ["policies"], { b: 2 });
    expect(appended).toContain('// keep a\n    { "a": 1 },\n    {"b":2}\n');
    expect(parse(appended).policies).toEqual([{ a: 1 }, { b: 2 }]);
    expect(parse(appendJsonArrayItem("", ["policies"], 1))).toEqual({ policies: [1] });
  });
});

describe("syntax errors", () => {
  const secret = "sk-live-abc123";

  test("a TOML error names the position and not the source line", () => {
    expect(() => parseTomlDocument(`[env]\nAPI_KEY = ${secret}\n`, "config.toml")).toThrow(
      "config.toml is not valid TOML at line 2, column 11.",
    );
    expect(() => parseTomlDocument(`API_KEY = ${secret}\n`, "config.toml")).not.toThrow(secret);
  });

  test("a YAML error names the error and not the source line", () => {
    const text = `---\ntoken: "${secret}\nname: x\n---\nBody`;
    expect(() => parseMarkdownDocument(text, "agent.md")).toThrow("agent.md has invalid YAML");
    expect(() => parseMarkdownDocument(text, "agent.md")).not.toThrow(secret);
  });
});
